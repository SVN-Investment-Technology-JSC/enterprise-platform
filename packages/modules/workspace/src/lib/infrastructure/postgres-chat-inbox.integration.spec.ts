import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool, resetSchemaProbeCache } from '@enterprise-platform/adapter-database';
import { CHAT_MENTION_ALL_ID } from '@enterprise-platform/contracts-workspace';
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
    await newProject('QA-IB', 'Hộp thư');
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

  it('đã là thành viên dự án thì thấy chat của MỌI công việc trong dự án (không chỉ việc mình phụ trách); người ngoài dự án thì không', async () => {
    const project = await newProject('QA-IB1', 'Quan hệ');
    const shared = await work(project, 'Việc có người cùng làm', { participantUserIds: [coWorker] });
    const quiet = await work(project, 'Việc riêng của người phụ trách');
    await say('work_item', shared.id, project, owner, 'Nhờ cả hai xem giúp');
    await say('work_item', quiet.id, project, owner, 'Hỏi riêng người phụ trách');
    const both = ['Việc có người cùng làm', 'Việc riêng của người phụ trách'];

    // Phụ trách, người cùng làm, thành viên không liên quan trực tiếp, người chỉ được nhắc: ai là thành viên dự án đều thấy cả hai kênh.
    for (const member of [assignee, coWorker, bystander, mentioned]) {
      expect((await titles(member)).filter((title) => title.startsWith('Việc')).sort()).toEqual([...both].sort());
    }
    // Người gửi là chủ dự án (thành viên) cũng thấy; người ngoài dự án không thấy gì.
    expect(await titles(outsider)).toEqual([]);
  });

  it('tín hiệu realtime tin mới báo MỌI thành viên dự án (để chấm đỏ icon chat tăng ngay), trừ người gửi và người ngoài dự án', async () => {
    const project = await newProject('QA-IB1R', 'Tín hiệu');
    const task = await work(project, 'Việc để báo tín hiệu');
    const sent = await say('work_item', task.id, project, owner, 'Có tin mới cho cả dự án');
    const signal = (
      await pool.query(
        `SELECT payload FROM integration_schema.outbox_events
          WHERE event_type = 'workspace.chat.changed' AND aggregate_id = $1 AND payload->'payload'->>'change' = 'created'`,
        [sent.id],
      )
    ).rows[0]?.payload?.payload as { recipientUserIds?: string[] } | undefined;
    expect([...(signal?.recipientUserIds ?? [])].sort()).toEqual([assignee, coWorker, bystander, mentioned].sort());
    expect(signal?.recipientUserIds).not.toContain(outsider);
    expect(signal?.recipientUserIds).not.toContain(owner);
  });

  it('gồm cả kênh chung của dự án; đủ thông tin dự án, công việc và tin cuối', async () => {
    const project = await newProject('QA-IB2', 'Dự án thông tin');
    const task = await work(project, 'Việc để nhắn');
    await say('project', project, project, owner, 'Thông báo chung cho cả nhóm');
    // Trao đổi CHUNG của dự án cũng nằm trong hộp thư (kind 'project', workItemId là id dự án).
    const general = (await inbox(assignee, { limit: 100 })).items.find((entry) => entry.kind === 'project' && entry.projectId === project);
    expect(general).toMatchObject({ workItemId: project, workItemTitle: 'Trao đổi chung', workItemCode: '', projectName: 'Dự án thông tin', unread: 1 });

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

  it('trao đổi CHUNG của dự án: thành viên thấy và tính chưa đọc/@, người ngoài dự án không; ghim, tắt, đánh dấu chưa đọc, ẩn, đọc nhẹ chạy với id dự án', async () => {
    const project = await newProject('QA-IBP', 'Kênh chung');
    const task = await work(project, 'Việc cùng dự án');
    await say('work_item', task.id, project, owner, 'tin ở việc');
    const hello = await say('project', project, project, owner, 'Họp chung 9h');
    // Tín hiệu realtime của kênh dự án cũng tới mọi thành viên dự án (chấm đỏ và thông báo Windows), trừ người gửi.
    const signal = (
      await pool.query(
        `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'workspace.chat.changed' AND aggregate_id = $1 AND payload->'payload'->>'change' = 'created'`,
        [hello.id],
      )
    ).rows[0]?.payload?.payload as { recipientUserIds?: string[] } | undefined;
    expect([...(signal?.recipientUserIds ?? [])].sort()).toEqual([assignee, coWorker, bystander, mentioned].sort());
    await say('project', project, project, owner, 'Nhắc cả nhóm', [CHAT_MENTION_ALL_ID]);
    const svc = new ChatService(store, new ProjectService(store));
    const as = (userId: string): WorkspaceActor => ({ ...actor, userId });
    const general = async (userId: string) => (await inbox(userId, { limit: 100 })).items.find((entry) => entry.kind === 'project' && entry.projectId === project);
    for (const member of [assignee, coWorker, bystander, mentioned]) expect(await general(member)).toMatchObject({ unread: 2, unreadMentions: 1 });
    expect(await general(outsider)).toBeUndefined();
    expect((await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total).toBeGreaterThanOrEqual(3);

    expect(await svc.updateInboxPrefs(as(assignee), project, { pinned: true })).toMatchObject({ kind: 'project', pinnedAt: expect.any(String) });
    expect((await inbox(assignee, { limit: 100 })).items[0]).toMatchObject({ kind: 'project', projectId: project });
    expect(await svc.updateInboxPrefs(as(assignee), project, { muted: true })).toMatchObject({ muted: true });
    await expect(svc.updateInboxPrefs(as(outsider), project, { pinned: true })).rejects.toMatchObject({ statusCode: 404 });
    await svc.markInboxRead(as(assignee), project);
    expect(await general(assignee)).toMatchObject({ unread: 0, unreadMentions: 0 });
    await svc.deleteInboxConversation(as(assignee), project);
    expect(await general(assignee)).toBeUndefined();
    expect(await general(coWorker)).toMatchObject({ unread: 2 });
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
    // Người thấy mọi dự án (cờ allProjects) thấy cả dự án họ không phải thành viên; không có cờ thì người ngoài dự án không thấy.
    expect(await titles(outsider, true)).toContain('Việc còn');
    expect(await titles(outsider)).not.toContain('Việc còn');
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
    // Thành viên dự án không phụ trách việc này cũng đếm chưa đọc (4 tin của người khác); người ngoài dự án thì 0.
    expect((await inbox(bystander, { limit: 100 })).items.find((candidate) => candidate.workItemId === task.id)).toMatchObject({ unread: 4, unreadMentions: 0 });
    expect((await store.chat.inboxUnread(tenantId, bystander, { allProjects: false })).total).toBeGreaterThanOrEqual(4);
    expect((await store.chat.inboxUnread(tenantId, outsider, { allProjects: false })).total).toBe(0);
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
      // Xoá tin ghi sự kiện cùng giao dịch để notification-worker xoá thông báo đã phát vì tin đó (không mang nội dung tin).
      const removed = (
        await pool.query(
          `SELECT payload FROM integration_schema.outbox_events WHERE event_type = 'workspace.chat-message.deleted' AND aggregate_id = $1`,
          [gone.id],
        )
      ).rows.map((r) => (r.payload as { payload: Record<string, unknown> }).payload);
      // Sự kiện chỉ mang định danh (không có nội dung tin); kèm nơi chứa tin và người nhận để thay thông báo đẩy còn trên máy.
      expect(removed).toEqual([
        {
          messageId: gone.id,
          threadId: expect.any(String),
          actorUserId: owner,
          entityId: expect.any(String),
          recipientUserIds: expect.any(Array),
          // Tin vừa xoá là tin mới nhất của luồng: máy khách thay thông báo đẩy đang hiện (thẻ ep-chat-w:<luồng>).
          latest: true,
        },
      ]);
      expect(removed[0]).not.toHaveProperty('body');
      expect(removed[0]['recipientUserIds']).not.toContain(owner);
      await expect(service.locate(actor, gone.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.reply(actor, gone.id, { body: 'Ok' })).rejects.toMatchObject({ statusCode: 400 });
      // Xoá xong, đọc luồng qua service không còn thấy tin.
      const thread = await service.thread(actor, 'work_item', task.id);
      expect(thread.messages).toEqual([]);
    });
  });

  describe('tuỳ chọn riêng của người dùng (ghim, tắt thông báo, chưa đọc, ẩn, xoá hội thoại)', () => {
    const as = (userId: string): WorkspaceActor => ({ ...actor, userId });
    const service = () => new ChatService(store, new ProjectService(store));
    const row = async (userId: string, workItemId: string) =>
      (await inbox(userId, { limit: 100 })).items.find((entry) => entry.workItemId === workItemId);
    const noticesFor = async (messageId: string, type: string) =>
      (
        await pool.query(
          `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 AND aggregate_id = $2`,
          [type, messageId],
        )
      ).rows.map((r) => r.payload as { data?: Record<string, unknown> } & Record<string, unknown>);
    const recipients = (payload: Record<string, unknown> | undefined): string[] => {
      const body = ((payload as { payload?: unknown })?.payload ?? payload) as { recipientUserIds?: string[]; mentionedUserIds?: string[] };
      return body?.recipientUserIds ?? body?.mentionedUserIds ?? [];
    };

    it('mặc định không ghim/tắt/ẩn; ghim đưa kênh lên đầu (ghim sau đứng trên), bỏ ghim trả về thứ tự theo tin cuối', async () => {
      const project = await newProject('QA-PF1', 'Ghim');
      const a = await work(project, 'Việc A', { participantUserIds: [coWorker] });
      const b = await work(project, 'Việc B');
      const c = await work(project, 'Việc C');
      await say('work_item', a.id, project, owner, 'a');
      await say('work_item', b.id, project, owner, 'b');
      await say('work_item', c.id, project, owner, 'c');
      expect(await row(assignee, a.id)).toMatchObject({ muted: false, mutedUntil: null, pinnedAt: null, markedUnread: false });
      const base = (await titles(assignee)).filter((t) => ['Việc A', 'Việc B', 'Việc C'].includes(t));
      expect(base).toEqual(['Việc C', 'Việc B', 'Việc A']);

      const svc = service();
      const pinnedA = await svc.updateInboxPrefs(as(assignee), a.id, { pinned: true });
      expect(pinnedA.pinnedAt).not.toBeNull();
      await svc.updateInboxPrefs(as(assignee), b.id, { pinned: true });
      // Bấm ghim lại không đổi mốc ghim cũ.
      expect((await svc.updateInboxPrefs(as(assignee), a.id, { pinned: true })).pinnedAt).toBe(pinnedA.pinnedAt);
      const order = (await titles(assignee)).filter((t) => ['Việc A', 'Việc B', 'Việc C'].includes(t));
      expect(order).toEqual(['Việc B', 'Việc A', 'Việc C']);
      // Chỉ ghim phía mình: người khác (cùng làm) không thấy đổi gì.
      expect((await row(coWorker, a.id))?.pinnedAt).toBeNull();

      await svc.updateInboxPrefs(as(assignee), b.id, { pinned: false });
      await svc.updateInboxPrefs(as(assignee), a.id, { pinned: false });
      const after = (await titles(assignee)).filter((t) => ['Việc A', 'Việc B', 'Việc C'].includes(t));
      expect(after).toEqual(['Việc C', 'Việc B', 'Việc A']);
    });

    it('kênh ghim luôn ở trang đầu, không lặp ở các trang sau, phân trang vẫn đủ và đúng thứ tự', async () => {
      const project = await newProject('QA-PF2', 'Ghim phân trang');
      const tasks = [];
      for (let i = 0; i < 5; i += 1) {
        const task = await work(project, `Ghim-trang ${i}`);
        await say('work_item', task.id, project, owner, `tin ${i}`);
        tasks.push(task);
      }
      const svc = service();
      await svc.updateInboxPrefs(as(assignee), (tasks[0] as { id: string }).id, { pinned: true });
      const first = await inbox(assignee, { limit: 2 });
      expect(first.items[0]?.workItemTitle).toBe('Ghim-trang 0');
      const seen = [...first.items.map((e) => e.workItemId)];
      let cursor = first.nextBefore;
      let guard = 0;
      while (cursor && guard++ < 50) {
        const page = await inbox(assignee, { limit: 2, before: cursor });
        expect(page.items.every((e) => e.pinnedAt === null)).toBe(true);
        seen.push(...page.items.map((e) => e.workItemId));
        cursor = page.nextBefore;
      }
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(expect.arrayContaining(tasks.map((t) => (t as { id: string }).id)));
    });

    it('tắt thông báo: dòng báo muted + hạn; không tính vào chấm đỏ; hết hạn tự bật lại; bật lại tính lại', async () => {
      const project = await newProject('QA-PF3', 'Tắt thông báo');
      const task = await work(project, 'Việc tắt thông báo');
      await say('work_item', task.id, project, owner, 'một');
      const unmuted = await store.chat.inboxUnread(tenantId, assignee, { allProjects: false });
      const svc = service();
      const until = new Date(Date.now() + 3_600_000).toISOString();
      const muted = await svc.updateInboxPrefs(as(assignee), task.id, { muted: true, mutedUntil: until });
      expect(muted).toMatchObject({ muted: true, unread: 1 });
      expect(new Date(muted.mutedUntil as string).getTime()).toBe(new Date(until).getTime());
      const during = await store.chat.inboxUnread(tenantId, assignee, { allProjects: false });
      expect(during.total).toBe(unmuted.total - 1);
      expect(during.channels).toBe(unmuted.channels - 1);

      // Hết hạn (ép mốc về quá khứ): tự coi là đã bật, không cần tác vụ nền.
      await pool.query(`UPDATE workspace_schema.chat_channel_prefs SET muted_until = now() - interval '1 minute' WHERE channel_id = $1`, [
        muted.channelId,
      ]);
      expect(await row(assignee, task.id)).toMatchObject({ muted: false, mutedUntil: null });
      expect((await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total).toBe(unmuted.total);

      // Tắt vô thời hạn rồi bật lại.
      expect(await svc.updateInboxPrefs(as(assignee), task.id, { muted: true })).toMatchObject({ muted: true, mutedUntil: null });
      expect(await svc.updateInboxPrefs(as(assignee), task.id, { muted: false })).toMatchObject({ muted: false, mutedUntil: null });
      expect((await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total).toBe(unmuted.total);
    });

    it('đánh dấu chưa đọc: dòng báo markedUnread, chấm đỏ sáng (tính 1 khi không còn tin chưa đọc); mở luồng hoặc gửi tin thì tắt', async () => {
      const project = await newProject('QA-PF4', 'Chưa đọc thủ công');
      const task = await work(project, 'Việc đánh dấu');
      const sent = await say('work_item', task.id, project, owner, 'một');
      const channelId = (await row(assignee, task.id))?.channelId as string;
      await store.chat.markRead(tenantId, channelId, assignee, sent.id);
      const base = await store.chat.inboxUnread(tenantId, assignee, { allProjects: false });
      const svc = service();
      expect(await svc.updateInboxPrefs(as(assignee), task.id, { markedUnread: true })).toMatchObject({ markedUnread: true, unread: 0 });
      const marked = await store.chat.inboxUnread(tenantId, assignee, { allProjects: false });
      expect(marked.total).toBe(base.total + 1);
      expect(marked.channels).toBe(base.channels + 1);

      await svc.thread(as(assignee), 'work_item', task.id);
      expect((await row(assignee, task.id))?.markedUnread).toBe(false);
      expect(await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).toEqual(base);

      await svc.updateInboxPrefs(as(assignee), task.id, { markedUnread: true });
      const reply = await say('work_item', task.id, project, assignee, 'tôi trả lời');
      await store.chat.markRead(tenantId, channelId, assignee, reply.id);
      expect((await row(assignee, task.id))?.markedUnread).toBe(false);
    });

    it('ẩn: biến khỏi hộp thư và chấm đỏ cho tới khi có tin MỚI; tin mới đưa kênh hiện lại; bỏ ẩn hiện lại ngay', async () => {
      const project = await newProject('QA-PF5', 'Ẩn');
      const task = await work(project, 'Việc bị ẩn', { participantUserIds: [coWorker] });
      await say('work_item', task.id, project, owner, 'cũ');
      const svc = service();
      const unreadBefore = (await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total;
      const hidden = await svc.updateInboxPrefs(as(assignee), task.id, { hidden: true });
      expect(hidden.workItemId).toBe(task.id);
      expect(await row(assignee, task.id)).toBeUndefined();
      expect((await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total).toBe(unreadBefore - 1);
      // Người khác vẫn thấy kênh.
      expect(await row(coWorker, task.id)).toBeDefined();
      await say('work_item', task.id, project, owner, 'mới');
      // Ẩn không xoá lịch sử: hiện lại đủ 2 tin chưa đọc.
      expect(await row(assignee, task.id)).toMatchObject({ unread: 2 });
      await svc.updateInboxPrefs(as(assignee), task.id, { hidden: true });
      expect(await row(assignee, task.id)).toBeUndefined();
      await svc.updateInboxPrefs(as(assignee), task.id, { hidden: false });
      expect(await row(assignee, task.id)).toBeDefined();
    });

    it('xoá hội thoại phía mình: tin cũ biến khỏi luồng của riêng người đó, người khác vẫn đủ; có tin mới thì hiện lại chỉ với tin sau mốc; bỏ ghim', async () => {
      const project = await newProject('QA-PF6', 'Xoá hội thoại');
      const task = await work(project, 'Việc xoá phía mình', { participantUserIds: [coWorker] });
      await say('work_item', task.id, project, owner, 'cũ 1');
      await say('work_item', task.id, project, owner, 'cũ 2');
      const svc = service();
      await svc.updateInboxPrefs(as(assignee), task.id, { pinned: true, markedUnread: true });
      await svc.deleteInboxConversation(as(assignee), task.id);
      expect(await row(assignee, task.id)).toBeUndefined();
      expect((await svc.thread(as(assignee), 'work_item', task.id)).messages).toEqual([]);
      expect((await svc.thread(as(owner), 'work_item', task.id)).messages.map((m) => m.body)).toEqual(['cũ 1', 'cũ 2']);
      expect(await row(coWorker, task.id)).toBeDefined();

      await say('work_item', task.id, project, owner, 'mới sau xoá');
      const back = await row(assignee, task.id);
      expect(back).toMatchObject({ unread: 1, pinnedAt: null, markedUnread: false });
      expect(back?.lastMessage?.body).toBe('mới sau xoá');
      expect((await svc.thread(as(assignee), 'work_item', task.id)).messages.map((m) => m.body)).toEqual(['mới sau xoá']);
      // Phía người gửi vẫn nguyên.
      expect((await svc.thread(as(owner), 'work_item', task.id)).messages).toHaveLength(3);
    });

    it('người ngoài dự án nhận 404 khi đổi tuỳ chọn hay xoá hội thoại; thành viên dự án (kể cả không phụ trách) đổi được', async () => {
      const project = await newProject('QA-PF7', 'Không liên quan');
      const task = await work(project, 'Việc riêng tư');
      await say('work_item', task.id, project, owner, 'riêng');
      const svc = service();
      await expect(svc.updateInboxPrefs(as(outsider), task.id, { pinned: true })).rejects.toMatchObject({ statusCode: 404 });
      await expect(svc.deleteInboxConversation(as(outsider), task.id)).rejects.toMatchObject({ statusCode: 404 });
      expect((await svc.updateInboxPrefs(as(bystander), task.id, { pinned: true })).pinnedAt).not.toBeNull();
      await expect(svc.updateInboxPrefs(as(assignee), randomUUID(), { pinned: true })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('thông báo: người tắt kênh không nhận thông báo "có tin mới" nhưng VẪN nhận khi bị nhắc đích danh; người khác vẫn nhận; hết hạn tắt thì nhận lại', async () => {
      const project = await newProject('QA-PF8', 'Thông báo tắt');
      const task = await work(project, 'Việc thông báo', { participantUserIds: [coWorker] });
      await say('work_item', task.id, project, owner, 'khởi động');
      const svc = service();
      await svc.updateInboxPrefs(as(assignee), task.id, { muted: true });
      await svc.updateInboxPrefs(as(coWorker), task.id, { muted: true, mutedUntil: new Date(Date.now() + 3_600_000).toISOString() });

      // Mọi thành viên dự án (trừ người gửi) đều nhận "có tin mới" — kể cả người không phụ trách việc này; người tắt kênh thì không.
      const hello = await say('work_item', task.id, project, owner, 'xin chào cả nhà');
      expect(recipients((await noticesFor(hello.id, 'workspace.chat.message.created'))[0]).sort()).toEqual([bystander, mentioned].sort());
      // Sự kiện mang cả danh sách người đang tắt kênh (để bên gửi cộng quản trị mà không báo người đã tắt).
      const helloBody = ((await noticesFor(hello.id, 'workspace.chat.message.created'))[0] as { payload: { mutedUserIds?: string[] } }).payload;
      expect([...(helloBody.mutedUserIds ?? [])].sort()).toEqual([assignee, coWorker].sort());

      const ping = await say('work_item', task.id, project, owner, 'gọi @assignee và @mentioned', [assignee, mentioned]);
      const mentionNotice = await noticesFor(ping.id, 'workspace.mention.created');
      expect(mentionNotice).toHaveLength(1);
      // Người bị nhắc đích danh vẫn nhận dù đã tắt kênh (assignee đã tắt, mentioned chưa tắt).
      expect(recipients(mentionNotice[0]).sort()).toEqual([assignee, mentioned].sort());

      // Coworker hết hạn tắt thì nhận lại.
      await pool.query(`UPDATE workspace_schema.chat_channel_prefs SET muted_until = now() - interval '1 minute' WHERE user_id = $1`, [coWorker]);
      const later = await say('work_item', task.id, project, owner, 'tin sau khi hết hạn');
      const notice = await noticesFor(later.id, 'workspace.chat.message.created');
      expect(recipients(notice[0]).sort()).toEqual([bystander, coWorker, mentioned].sort());
    });

    it('thẻ @all: nhắc mọi thành viên dự án chứa việc, trừ người gửi, KỂ CẢ người đã tắt kênh; không báo "có tin mới" trùng; đếm nhắc chưa đọc', async () => {
      const project = await newProject('QA-ALL1', 'Nhắc cả nhóm');
      const task = await work(project, 'Việc nhắc cả nhóm', { participantUserIds: [coWorker] });
      await say('work_item', task.id, project, owner, 'khởi động');
      const svc = service();
      await svc.updateInboxPrefs(as(coWorker), task.id, { muted: true });

      const unreadBefore = await store.chat.inboxUnread(tenantId, coWorker, { allProjects: false });
      const all = await say('work_item', task.id, project, owner, '@all nộp báo cáo trước 17h', [CHAT_MENTION_ALL_ID]);
      expect(all.mentions).toEqual([CHAT_MENTION_ALL_ID]);
      const notice = await noticesFor(all.id, 'workspace.mention.created');
      expect(notice).toHaveLength(1);
      // Mọi thành viên dự án nhận (phụ trách, thành viên khác, người chỉ được nhắc ở tin khác, cả người cùng làm đã tắt kênh); người gửi không.
      expect(recipients(notice[0]).sort()).toEqual([assignee, bystander, coWorker, mentioned].sort());
      expect((notice[0] as { payload: { payload?: { mentionAll?: boolean } } }).payload).toMatchObject({ mentionAll: true });
      // Không báo "có tin mới" cho thành viên (đã có thông báo nhắc tên): sự kiện vẫn ghi nhưng danh sách thành viên rỗng (để bên gửi cộng quản trị).
      const allNotice = await noticesFor(all.id, 'workspace.chat.message.created');
      expect(allNotice.flatMap((event) => recipients(event))).toEqual([]);

      // Đếm nhắc chưa đọc: mọi người có 1 nhắc (thẻ @all), kể cả người đang tắt kênh (@all vượt qua việc tắt).
      expect(await row(assignee, task.id)).toMatchObject({ unread: 2, unreadMentions: 1 });
      expect(await row(bystander, task.id)).toMatchObject({ unread: 2, unreadMentions: 1 });
      expect(await row(coWorker, task.id)).toMatchObject({ muted: true, unreadMentions: 1 });
      // Chấm đỏ của kênh đang tắt chỉ tính tin nhắc đích danh: 1 (không phải 2 tin chưa đọc).
      const unreadAfter = await store.chat.inboxUnread(tenantId, coWorker, { allProjects: false });
      expect(unreadAfter.total - unreadBefore.total).toBe(1);
      expect(unreadAfter.mentions - unreadBefore.mentions).toBe(1);
      expect(unreadAfter.channels - unreadBefore.channels).toBe(1);

      // Nhắc đích danh kèm @all: mỗi người chỉ nhận một thông báo.
      const both = await say('work_item', task.id, project, owner, '@all và @mentioned xem', [CHAT_MENTION_ALL_ID, mentioned]);
      const bothNotice = await noticesFor(both.id, 'workspace.mention.created');
      expect(bothNotice).toHaveLength(1);
      expect(recipients(bothNotice[0]).sort()).toEqual([assignee, bystander, coWorker, mentioned].sort());
    });

    it('tenant chưa chạy migration 0044: hộp thư và chấm đỏ vẫn chạy, mặc định không ghim/tắt; mở luồng và gửi tin không lỗi', async () => {
      const project = await newProject('QA-PF9', 'Thiếu bảng');
      const task = await work(project, 'Việc thiếu bảng');
      const sent = await say('work_item', task.id, project, owner, 'một');
      const channelId = (await row(assignee, task.id))?.channelId as string;
      await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs RENAME TO chat_channel_prefs_off');
      // Kiểm tra schema được nhớ theo DB trong tiến trình: giả "chưa migrate" thì xoá phần đã nhớ, trả bảng xong xoá lại.
      resetSchemaProbeCache();
      try {
        expect(await row(assignee, task.id)).toMatchObject({ muted: false, pinnedAt: null, markedUnread: false, unread: 1 });
        expect((await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total).toBeGreaterThanOrEqual(1);
        const svc = service();
        expect((await svc.thread(as(assignee), 'work_item', task.id)).messages).toHaveLength(1);
        await store.chat.markRead(tenantId, channelId, assignee, sent.id);
        await say('work_item', task.id, project, owner, 'hai', [assignee]);
      } finally {
        await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs_off RENAME TO chat_channel_prefs');
        resetSchemaProbeCache();
      }
    });
  });
});
