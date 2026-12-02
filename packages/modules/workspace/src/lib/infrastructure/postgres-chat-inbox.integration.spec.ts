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

/** Hộp thư trao đổi công việc (tab "Công việc" của khung chat nội bộ) và tin đã xoá: SQL thật (PostgreSQL). */
integration('Workspace: hộp thư trao đổi công việc và tin đã xoá (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, assignee, coWorker, bystander, mentioned, outsider] = Array.from({ length: 6 }, () => randomUUID());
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
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: ReturnType<typeof createPostgresPool>;
  let store: PostgresWorkspaceStore;
  let items: WorkItemService;
  let projectId: string;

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
    projectId = await newProject('QA-IB', 'Hộp thư');
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  async function newProject(code: string, name: string, members: string[] = [assignee, coWorker, bystander, mentioned]) {
    const id = (await store.project.create(tenantId, owner, { code, name } as never)).id;
    await store.member.replaceAll(tenantId, id, owner, [
      { userId: owner, role: 'owner' },
      ...members.map((userId) => ({ userId, role: 'member' as const })),
    ]);
    return id;
  }
  const work = (project: string, title: string, over: Record<string, unknown> = {}) =>
    items.create(actor, { projectId: project, title, assigneeUserId: assignee, ...over } as never);
  const say = async (
    entityType: 'project' | 'work_item',
    entityId: string,
    project: string,
    sender: string,
    body: string,
    mentions: string[] = [],
  ) => {
    const channel = await store.chat.ensureChannel(tenantId, sender, { entityType, entityId, projectId: project });
    return store.chat.sendMessage(tenantId, sender, { channelId: channel.id, body, mentions });
  };
  const inbox = (userId: string, query: { before?: string; limit?: number; allProjects?: boolean } = {}) =>
    store.chat.listInbox(tenantId, userId, { limit: query.limit ?? 30, before: query.before, allProjects: query.allProjects ?? false });
  const titles = async (userId: string, allProjects = false) =>
    (await inbox(userId, { limit: 100, allProjects })).items.map((entry) => entry.workItemTitle);

  it('chỉ người liên quan thấy kênh: phụ trách, cùng làm, được nhắc tên; thành viên khác và người ngoài thì không', async () => {
    const project = await newProject('QA-IB1', 'Quan hệ');
    const shared = await work(project, 'Việc có người cùng làm', { participantUserIds: [coWorker] });
    const quiet = await work(project, 'Việc riêng của người phụ trách');
    await say('work_item', shared.id, project, owner, 'Nhờ cả hai xem giúp');
    await say('work_item', quiet.id, project, owner, 'Hỏi riêng người phụ trách');

    expect(await titles(assignee)).toEqual(expect.arrayContaining(['Việc có người cùng làm', 'Việc riêng của người phụ trách']));
    // Người cùng làm chỉ thấy việc mình tham gia.
    expect((await titles(coWorker)).filter((title) => title.startsWith('Việc'))).toEqual(['Việc có người cùng làm']);
    // Thành viên dự án không liên quan, người ngoài dự án: không thấy gì của dự án này.
    expect((await titles(bystander)).some((title) => title.startsWith('Việc'))).toBe(false);
    expect(await titles(outsider)).toEqual([]);

    // Được nhắc tên trong một tin: kênh đó vào hộp thư của người được nhắc (chỉ kênh đó).
    await say('work_item', quiet.id, project, owner, 'Nhờ @mentioned góp ý', [mentioned]);
    expect((await titles(mentioned)).filter((title) => title.startsWith('Việc'))).toEqual(['Việc riêng của người phụ trách']);
  });

  it('không gồm kênh chung của dự án; đủ thông tin dự án, công việc và tin cuối', async () => {
    const project = await newProject('QA-IB2', 'Dự án thông tin');
    const task = await work(project, 'Việc để nhắn');
    await say('project', project, project, owner, 'Thông báo chung cho cả nhóm');
    expect((await titles(assignee)).includes('Dự án thông tin')).toBe(false);
    expect((await inbox(assignee, { limit: 100 })).items.some((entry) => entry.projectId === project)).toBe(false);

    const first = await say('work_item', task.id, project, owner, 'Dòng đầu');
    const last = await say('work_item', task.id, project, coWorker, 'x'.repeat(400));
    const entry = (await inbox(assignee, { limit: 100 })).items.find((candidate) => candidate.workItemId === task.id);
    expect(entry).toMatchObject({
      workItemTitle: 'Việc để nhắn',
      projectId: project,
      projectCode: 'QA-IB2',
      projectName: 'Dự án thông tin',
      unread: 2,
      unreadMentions: 0,
    });
    expect(entry?.workItemCode).toMatch(/\S/);
    expect(entry?.lastMessage).toMatchObject({ id: last.id, senderId: coWorker, isDeleted: false, hasAttachment: false });
    expect(entry?.lastMessage?.body.length).toBe(300);
    expect(entry?.lastMessageAt).toBe(entry?.lastMessage?.createdAt);
    expect(first.id).not.toBe(last.id);
  });

  it('công việc đã xoá và dự án người xem không còn là thành viên thì biến khỏi hộp thư; người thấy mọi dự án vẫn thấy', async () => {
    const project = await newProject('QA-IB3', 'Quyền dự án');
    const stays = await work(project, 'Việc còn');
    const goes = await work(project, 'Việc bị xoá');
    await say('work_item', stays.id, project, owner, 'tin còn');
    await say('work_item', goes.id, project, owner, 'tin mồ côi');
    await pool.query('DELETE FROM workspace_schema.work_items WHERE id = $1', [goes.id]);
    expect(await titles(assignee)).toContain('Việc còn');
    expect(await titles(assignee)).not.toContain('Việc bị xoá');

    // Người phụ trách bị gỡ khỏi dự án: không đọc được luồng nên cũng không thấy trong hộp thư.
    await store.member.replaceAll(tenantId, project, owner, [{ userId: owner, role: 'owner' }]);
    expect(await titles(assignee)).not.toContain('Việc còn');
    expect(await titles(assignee, true)).toContain('Việc còn');
    // Người thấy mọi dự án vẫn cần có liên quan tới việc: người không liên quan không thấy dù thấy mọi dự án.
    expect(await titles(outsider, true)).not.toContain('Việc còn');
  });

  it('tin đã xoá: tin cuối là tin chưa xoá mới nhất, kênh mà mọi tin đã xoá thì không vào hộp thư, không tính chưa đọc', async () => {
    const project = await newProject('QA-IB4', 'Tin xoá');
    const task = await work(project, 'Việc có tin xoá');
    const other = await work(project, 'Việc xoá hết');
    const keep = await say('work_item', task.id, project, owner, 'giữ lại');
    const dropped = await say('work_item', task.id, project, owner, 'sẽ xoá');
    const only = await say('work_item', other.id, project, owner, 'tin duy nhất');
    await store.chat.softDeleteMessage(tenantId, owner, dropped.id);
    await store.chat.softDeleteMessage(tenantId, owner, only.id);

    const page = await inbox(assignee, { limit: 100 });
    const entry = page.items.find((candidate) => candidate.workItemId === task.id);
    expect(entry?.lastMessage).toMatchObject({ id: keep.id, body: 'giữ lại', isDeleted: false });
    expect(entry?.unread).toBe(1);
    expect(page.items.some((candidate) => candidate.workItemId === other.id)).toBe(false);
  });

  it('chưa đọc và nhắc tên theo con trỏ đọc; mở luồng (markRead) thì hết; tin của chính mình không tính; tổng khớp từng dòng', async () => {
    const project = await newProject('QA-IB5', 'Chưa đọc');
    const task = await work(project, 'Việc đếm tin');
    await say('work_item', task.id, project, owner, 'một');
    const second = await say('work_item', task.id, project, owner, 'hai @assignee', [assignee]);
    await say('work_item', task.id, project, assignee, 'tin của chính mình');
    const before = (await inbox(assignee, { limit: 100 })).items.find((candidate) => candidate.workItemId === task.id);
    expect(before).toMatchObject({ unread: 2, unreadMentions: 1 });
    const total = await store.chat.inboxUnread(tenantId, assignee, { allProjects: false });
    const sum = (await inbox(assignee, { limit: 100 })).items.reduce((n, entry) => n + entry.unread, 0);
    expect(total.total).toBe(sum);
    expect(total.channels).toBe((await inbox(assignee, { limit: 100 })).items.filter((entry) => entry.unread > 0).length);

    // Đọc tới tin "hai": còn lại 0 (tin của chính mình không tính).
    await store.chat.markRead(tenantId, before?.channelId as string, assignee, second.id);
    const after = (await inbox(assignee, { limit: 100 })).items.find((candidate) => candidate.workItemId === task.id);
    expect(after).toMatchObject({ unread: 0, unreadMentions: 0 });
    // Tin mới sau mốc đọc: lại chưa đọc.
    await say('work_item', task.id, project, owner, 'ba');
    expect((await inbox(assignee, { limit: 100 })).items.find((candidate) => candidate.workItemId === task.id)?.unread).toBe(1);
    expect((await store.chat.inboxUnread(tenantId, bystander, { allProjects: false })).total).toBe(0);
  });

  it('phân trang theo mốc: mới nhất trước, không lặp không sót, kể cả nhiều kênh trùng giờ', async () => {
    const project = await newProject('QA-IB6', 'Phân trang');
    const tasks = [];
    for (let i = 0; i < 5; i += 1) tasks.push(await work(project, `Trang ${i}`));
    for (const task of tasks) await say('work_item', task.id, project, owner, `tin ${task.title}`);
    // 3 kênh cuối trùng đúng thời điểm tin cuối (micro giây), để buộc dùng cặp (thời điểm, id kênh) làm mốc.
    const same = '2026-12-02T10:00:00.123456Z';
    for (const task of tasks.slice(2)) {
      await pool.query(
        `UPDATE workspace_schema.chat_messages SET created_at = $2::timestamptz
          WHERE channel_id = (SELECT id FROM workspace_schema.chat_channels WHERE entity_id = $1)`,
        [task.id, same],
      );
      await pool.query(`UPDATE workspace_schema.chat_channels SET last_message_at = $2::timestamptz WHERE entity_id = $1`, [task.id, same]);
    }
    for (const [index, task] of tasks.slice(0, 2).entries()) {
      const at = `2026-12-02T0${index + 1}:00:00Z`;
      await pool.query(
        `UPDATE workspace_schema.chat_messages SET created_at = $2::timestamptz
          WHERE channel_id = (SELECT id FROM workspace_schema.chat_channels WHERE entity_id = $1)`,
        [task.id, at],
      );
      await pool.query(`UPDATE workspace_schema.chat_channels SET last_message_at = $2::timestamptz WHERE entity_id = $1`, [task.id, at]);
    }

    const everything = (await inbox(assignee, { limit: 100 })).items.filter((entry) => entry.projectId === project);
    expect(everything).toHaveLength(5);
    // Ba kênh trùng giờ đứng đầu, rồi 02:00 (Trang 1), rồi 01:00 (Trang 0).
    expect(everything.slice(3).map((entry) => entry.workItemTitle)).toEqual(['Trang 1', 'Trang 0']);

    const seen: string[] = [];
    let before: string | undefined;
    let guard = 0;
    for (;;) {
      const page = await inbox(assignee, { limit: 2, before });
      seen.push(...page.items.filter((entry) => entry.projectId === project).map((entry) => entry.channelId));
      guard += 1;
      if (!page.hasMore) {
        expect(page.nextBefore).toBeNull();
        break;
      }
      expect(page.nextBefore).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\|[0-9a-f-]{36}$/);
      before = page.nextBefore as string;
      expect(guard).toBeLessThan(20);
    }
    expect(seen).toEqual(everything.map((entry) => entry.channelId));
    expect(new Set(seen).size).toBe(5);
    // Mốc chỉ là thời điểm (không kèm id kênh): lấy các kênh có tin cũ hơn mốc đó.
    const older = await inbox(assignee, { limit: 100, before: '2026-12-02T02:00:00.000Z' });
    expect(older.items.filter((entry) => entry.projectId === project).map((entry) => entry.workItemTitle)).toEqual(['Trang 0']);
  });

  describe('tin đã xoá không còn xuất hiện ở các API đọc', () => {
    it('luồng công việc: bỏ tin đã xoá, hasMore tính trên tin còn lại, tin trả lời vẫn hiện', async () => {
      const project = await newProject('QA-DL1', 'Xoá luồng');
      const task = await work(project, 'Việc xoá luồng');
      const channel = await store.chat.ensureChannel(tenantId, owner, { entityType: 'work_item', entityId: task.id, projectId: project });
      const bodies = ['m0', 'm1', 'm2', 'm3', 'm4'];
      const sent = [];
      for (const body of bodies) sent.push(await store.chat.sendMessage(tenantId, owner, { channelId: channel.id, body, mentions: [] }));
      const reply = await store.chat.sendMessage(tenantId, owner, { channelId: channel.id, body: 'trả lời m1', mentions: [], parentId: sent[1]!.id });
      await store.chat.softDeleteMessage(tenantId, owner, sent[1]!.id); // cha đã xoá
      await store.chat.softDeleteMessage(tenantId, owner, sent[3]!.id);

      const all = await store.chat.listMessages(tenantId, channel.id, 50);
      expect(all.messages.map((message) => message.body)).toEqual(['m0', 'm2', 'm4', 'trả lời m1']);
      expect(all.messages.some((message) => message.isDeleted)).toBe(false);
      // Trang 2 tin: đúng hai tin mới nhất chưa xoá, còn tin cũ hơn; hasMore không bị đánh lừa bởi dòng đã xoá.
      const page = await store.chat.listMessages(tenantId, channel.id, 2);
      expect(page.messages.map((message) => message.body)).toEqual(['m4', 'trả lời m1']);
      expect(page.hasMore).toBe(true);
      const older = await store.chat.listMessages(tenantId, channel.id, 2, page.messages[0]!.id);
      expect(older.messages.map((message) => message.body)).toEqual(['m0', 'm2']);
      expect(older.hasMore).toBe(false);
      // Mốc trỏ vào tin đã xoá vẫn dùng được làm vị trí.
      const aroundDeleted = await store.chat.listMessages(tenantId, channel.id, 10, sent[3]!.id);
      expect(aroundDeleted.messages.map((message) => message.body)).toEqual(['m0', 'm2']);
      // Nhảy tới một tin: ngữ cảnh và phần sau đều bỏ tin đã xoá.
      const jump = await store.chat.listMessagesFrom(tenantId, channel.id, sent[2]!.id, 10, 5);
      expect(jump?.messages.map((message) => message.body)).toEqual(['m0', 'm2', 'm4', 'trả lời m1']);
      expect(reply.parentId).toBe(sent[1]!.id);
    });

    it('dòng thời gian dự án và danh sách công việc: bỏ tin đã xoá; trả lời tin cha đã xoá vẫn hiện, không còn dòng trích', async () => {
      const project = await newProject('QA-DL2', 'Xoá dòng thời gian');
      const task = await work(project, 'Việc xoá dòng thời gian');
      const parent = await say('work_item', task.id, project, owner, 'tin cha');
      const channel = await store.chat.ensureChannel(tenantId, owner, { entityType: 'work_item', entityId: task.id, projectId: project });
      await store.chat.sendMessage(tenantId, owner, { channelId: channel.id, body: 'câu trả lời', mentions: [], parentId: parent.id });
      const lone = await say('work_item', task.id, project, owner, 'tin sẽ xoá cuối');
      await store.chat.softDeleteMessage(tenantId, owner, parent.id);
      await store.chat.softDeleteMessage(tenantId, owner, lone.id);

      const timeline = await store.chat.listProjectTimeline(tenantId, project, 30);
      expect(timeline.items.map((entry) => entry.message.body)).toEqual(['câu trả lời']);
      expect(timeline.items[0]!.message.parentId).toBe(parent.id);
      expect(timeline.items[0]!.parent).toBeUndefined();
      const feed = await store.chat.listProjectFeedPage(tenantId, project, 1, 10, {});
      const entry = feed.items.find((candidate) => candidate.workItemId === task.id);
      expect(entry).toMatchObject({ messageCount: 1, latestBody: 'câu trả lời' });
      // Tìm kiếm không thấy nội dung đã xoá.
      const found = await store.chat.listProjectFeedPage(tenantId, project, 1, 10, { search: 'sẽ xoá cuối' });
      expect(found.items.some((candidate) => candidate.workItemId === task.id)).toBe(false);
    });

    it('danh sách người đã xem trỏ tới tin còn hiện, không trỏ vào tin đã xoá', async () => {
      const project = await newProject('QA-DL3', 'Xoá người xem');
      const task = await work(project, 'Việc người xem');
      const keep = await say('work_item', task.id, project, owner, 'tin giữ');
      const gone = await say('work_item', task.id, project, owner, 'tin xoá');
      const channel = await store.chat.ensureChannel(tenantId, owner, { entityType: 'work_item', entityId: task.id, projectId: project });
      await store.chat.markRead(tenantId, channel.id, assignee, gone.id);
      await store.chat.softDeleteMessage(tenantId, owner, gone.id);
      const readers = await store.chat.listReaders(tenantId, channel.id);
      expect(readers.find((reader) => reader.userId === assignee)?.messageId).toBe(keep.id);
    });

    it('qua ChatService: locate tin đã xoá là 404, trả lời tin cha đã xoá bị chặn', async () => {
      const project = await newProject('QA-DL4', 'Xoá dịch vụ');
      const task = await work(project, 'Việc dịch vụ');
      const gone = await say('work_item', task.id, project, owner, 'sẽ xoá');
      const service = new ChatService(store, new ProjectService(store));
      await expect(service.locate(actor, gone.id)).resolves.toMatchObject({ messageId: gone.id });
      await service.remove(actor, gone.id);
      await expect(service.locate(actor, gone.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.reply(actor, gone.id, { body: 'Ok' })).rejects.toMatchObject({ statusCode: 400 });
      // Xoá xong, đọc luồng qua service không còn thấy tin.
      const thread = await service.thread(actor, 'work_item', task.id);
      expect(thread.messages).toEqual([]);
    });
  });
});
