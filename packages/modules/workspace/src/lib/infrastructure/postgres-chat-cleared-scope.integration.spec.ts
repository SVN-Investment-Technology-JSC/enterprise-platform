import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool, resetSchemaProbeCache } from '@enterprise-platform/adapter-database';
import { ChatService } from '../application/chat.service.js';
import { DocumentService } from '../application/document.service.js';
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

/**
 * "Xoá hội thoại" phía mình phải áp dụng ở MỌI nơi đọc tin kênh công việc theo người (chấm đỏ theo dự án, danh sách trao đổi dự án,
 * dòng thời gian, luồng chỉ đọc, nhắc tên ở Công việc của tôi), và "Đánh dấu đã đọc" nhẹ từ hộp thư: SQL thật (PostgreSQL).
 */
integration('Workspace: mốc xoá hội thoại ở mọi nơi đọc tin và đánh dấu đã đọc nhẹ (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, assignee, outsider] = Array.from({ length: 3 }, () => randomUUID());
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
  let service: ChatService;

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
    const projects = new ProjectService(store);
    items = new WorkItemService(store, projects);
    service = new ChatService(store, projects);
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
      { userId: assignee, role: 'member' },
    ]);
    return id;
  }
  const work = (project: string, title: string) =>
    items.create(actor, { projectId: project, title, assigneeUserId: assignee } as never);
  const say = async (workItemId: string, project: string, sender: string, body: string, mentions: string[] = []) => {
    const channel = await store.chat.ensureChannel(tenantId, sender, {
      entityType: 'work_item',
      entityId: workItemId,
      projectId: project,
    });
    return store.chat.sendMessage(tenantId, sender, { channelId: channel.id, body, mentions });
  };
  /** Dựng một công việc có hai tin cũ (có nhắc tên người phụ trách), rồi người phụ trách xoá hội thoại phía mình. */
  async function clearedScenario(code: string) {
    const project = await newProject(code, 'Mốc xoá ' + code);
    const task = await work(project, 'Việc ' + code);
    await say(task.id, project, owner, 'tin cũ một', [assignee]);
    await say(task.id, project, owner, 'tin cũ hai');
    await service.deleteInboxConversation(as(assignee), task.id);
    return { project, task };
  }

  it('chấm đỏ theo dự án: tin cũ hơn mốc xoá không còn tính chưa đọc với riêng người xoá; tin mới thì tính', async () => {
    const { project, task } = await clearedScenario('QA-CL1');
    expect((await service.unread(as(assignee), project)).byNode[task.id] ?? 0).toBe(0);
    // Người khác không bị ảnh hưởng.
    const ownerView = await store.chat.unreadByProject(tenantId, project, owner);
    expect(ownerView.find((row) => row.entityId === task.id)).toBeUndefined();
    const assigneeBefore = await store.chat.unreadByProject(tenantId, project, assignee);
    expect(assigneeBefore.find((row) => row.entityId === task.id)).toBeUndefined();

    await say(task.id, project, owner, 'tin mới sau xoá');
    const after = await store.chat.unreadByProject(tenantId, project, assignee);
    expect(after.find((row) => row.entityId === task.id)?.unread).toBe(1);
  });

  it('danh sách trao đổi của dự án: tin xem trước, số tin và tìm kiếm của riêng người xoá chỉ tính từ mốc xoá', async () => {
    const { project, task } = await clearedScenario('QA-CL2');
    const entry = async (viewer: WorkspaceActor, search?: string) =>
      (await service.projectFeed(viewer, project, 1, 10, { search })).items.find((item) => item.workItemId === task.id);

    expect(await entry(as(assignee))).toMatchObject({ messageCount: 0 });
    expect((await entry(as(assignee)))?.latestBody).toBeUndefined();
    expect(await entry(as(owner))).toMatchObject({ messageCount: 2, latestBody: 'tin cũ hai' });
    // Tìm theo nội dung tin đã xoá phía mình: không khớp với người xoá, vẫn khớp với người khác.
    expect(await entry(as(assignee), 'tin cũ một')).toBeUndefined();
    expect(await entry(as(owner), 'tin cũ một')).toBeDefined();

    await say(task.id, project, owner, 'tin mới sau xoá');
    expect(await entry(as(assignee))).toMatchObject({ messageCount: 1, latestBody: 'tin mới sau xoá' });
  });

  it('dòng thời gian và luồng chỉ đọc của dự án: chỉ gồm tin sau mốc xoá với người xoá; người khác thấy đủ', async () => {
    const { project, task } = await clearedScenario('QA-CL3');
    await say(task.id, project, owner, 'tin mới sau xoá');
    const bodies = (page: { items: readonly { message: { body: string } }[] }) => page.items.map((item) => item.message.body);

    expect(bodies(await service.projectTimeline(as(assignee), project))).toEqual(['tin mới sau xoá']);
    expect(bodies(await service.projectTimeline(as(owner), project))).toEqual(['tin cũ một', 'tin cũ hai', 'tin mới sau xoá']);

    const feedThread = async (viewer: WorkspaceActor) =>
      (await service.projectFeedThread(viewer, project, task.id)).messages.map((message) => message.body);
    expect(await feedThread(as(assignee))).toEqual(['tin mới sau xoá']);
    expect(await feedThread(as(owner))).toEqual(['tin cũ một', 'tin cũ hai', 'tin mới sau xoá']);
  });

  it('nhắc tên ở Công việc của tôi: tin nhắc tên cũ hơn mốc xoá không còn hiện với người xoá', async () => {
    const { project, task } = await clearedScenario('QA-CL4');
    expect(await store.myWork.mentions(tenantId, assignee, 50)).toEqual([]);
    await say(task.id, project, owner, 'nhắc lại sau xoá', [assignee]);
    const after = await store.myWork.mentions(tenantId, assignee, 50);
    expect(after.map((mention) => mention.excerpt)).toEqual(['nhắc lại sau xoá']);
  });

  it('đánh dấu đã đọc nhẹ: đọc tới tin mới nhất còn hiện, gỡ dấu chưa đọc; người không liên quan nhận 404', async () => {
    const project = await newProject('QA-CL5', 'Đọc nhẹ');
    const task = await work(project, 'Việc đọc nhẹ');
    await say(task.id, project, owner, 'một');
    await say(task.id, project, owner, 'hai');
    const row = async () =>
      (await store.chat.listInbox(tenantId, assignee, { limit: 100, allProjects: false })).items.find(
        (entry) => entry.workItemId === task.id,
      );
    expect(await row()).toMatchObject({ unread: 2 });
    await service.updateInboxPrefs(as(assignee), task.id, { markedUnread: true });
    expect(await row()).toMatchObject({ unread: 2, markedUnread: true });
    const totalBefore = (await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total;

    await service.markInboxRead(as(assignee), task.id);
    expect(await row()).toMatchObject({ unread: 0, markedUnread: false });
    // Tổng chưa đọc của hộp thư giảm đúng số tin của kênh này (các kênh khác của người này trong DB thử không đổi).
    expect((await store.chat.inboxUnread(tenantId, assignee, { allProjects: false })).total).toBe(totalBefore - 2);
    // Gọi lại không lỗi; tin mới sau đó lại tính chưa đọc.
    await service.markInboxRead(as(assignee), task.id);
    await say(task.id, project, owner, 'ba');
    expect(await row()).toMatchObject({ unread: 1 });

    await expect(service.markInboxRead(as(outsider), task.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.markInboxRead(as(assignee), 'khong-phai-uuid')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('đánh dấu đã đọc nhẹ khi mọi tin đã bị xoá phía mình: chỉ gỡ dấu chưa đọc, không lỗi', async () => {
    const { task } = await clearedScenario('QA-CL6');
    // Kênh đang ẩn: hộp thư không còn dòng, nên người gọi nhận 404 như không thấy kênh (không rò rỉ trạng thái).
    await expect(service.markInboxRead(as(assignee), task.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('đổi tuỳ chọn riêng / đánh dấu đã đọc / xoá hội thoại: ghi tín hiệu prefs chỉ cho CHÍNH người đổi, không mang tin nhắn', async () => {
    const project = await newProject('QA-CL8', 'Tín hiệu prefs');
    const task = await work(project, 'Việc tín hiệu');
    await say(task.id, project, owner, 'nội dung bí mật');
    const signals = async () =>
      (
        await pool.query<{ payload: { payload: Record<string, unknown> } }>(
          `SELECT payload FROM integration_schema.outbox_events
            WHERE event_type = 'workspace.chat.changed' AND payload->'payload'->>'change' = 'prefs'
              AND payload->'payload'->>'entityId' = $1 ORDER BY occurred_at`,
          [task.id],
        )
      ).rows.map((row) => row.payload.payload);

    await service.updateInboxPrefs(as(assignee), task.id, { pinned: true });
    await service.markInboxRead(as(assignee), task.id);
    await service.deleteInboxConversation(as(assignee), task.id);
    const found = await signals();
    expect(found).toHaveLength(3);
    for (const payload of found) {
      expect(payload).toMatchObject({ change: 'prefs', actorUserId: assignee, recipientUserIds: [assignee], projectId: project });
      expect(JSON.stringify(payload)).not.toContain('bí mật');
      expect(payload).not.toHaveProperty('messageId');
    }
    // Lỗi quyền (người ngoài) không ghi tín hiệu nào thêm.
    await expect(service.updateInboxPrefs(as(outsider), task.id, { pinned: true })).rejects.toMatchObject({ statusCode: 404 });
    expect(await signals()).toHaveLength(3);
  });

  describe('bỏ tệp tải lên khung trao đổi mà chưa gửi (discardUnsentChatUpload)', () => {
    let documents: DocumentService;
    beforeAll(() => {
      documents = new DocumentService(store, new ProjectService(store), {} as never);
    });
    async function upload(project: string, createdBy: string, ageHours = 0) {
      const folder = await store.document.createFolder(tenantId, owner, { projectId: project, name: 'Tệp ' + randomUUID().slice(0, 6), depth: 1 });
      return (
        await pool.query<{ id: string }>(
          `INSERT INTO workspace_schema.documents (folder_id, project_id, name, created_by, created_at)
           VALUES ($1, $2, 'bao-gia.pdf', $3, now() - ($4 || ' hours')::interval) RETURNING id`,
          [folder.id, project, createdBy, String(ageHours)],
        )
      ).rows[0]?.id as string;
    }
    const statusOf = async (id: string) =>
      (await pool.query<{ status: string }>('SELECT status FROM workspace_schema.documents WHERE id = $1', [id])).rows[0]?.status;

    it('tệp của chính mình, vừa tải lên, chưa gửi: bỏ được (lưu trữ), gọi lại không lỗi', async () => {
      const project = await newProject('QA-CL9', 'Bỏ tệp');
      const id = await upload(project, assignee);
      await documents.discardUnsentChatUpload(as(assignee), id);
      expect(await statusOf(id)).toBe('archived');
      await expect(documents.discardUnsentChatUpload(as(assignee), id)).resolves.toBeUndefined();
    });

    it('không bỏ được: tệp của người khác, tệp đã gửi trong tin, tệp tải lên quá 2 giờ trước, người ngoài dự án', async () => {
      const project = await newProject('QA-CL10', 'Bỏ tệp bị chặn');
      const task = await work(project, 'Việc có tệp');

      const others = await upload(project, owner);
      await expect(documents.discardUnsentChatUpload(as(assignee), others)).rejects.toMatchObject({ statusCode: 403 });
      expect(await statusOf(others)).not.toBe('archived');

      const sent = await upload(project, assignee);
      const channel = await store.chat.ensureChannel(tenantId, assignee, { entityType: 'work_item', entityId: task.id, projectId: project });
      await store.chat.sendMessage(tenantId, assignee, {
        channelId: channel.id,
        body: '',
        mentions: [],
        attachmentDocumentId: sent,
        attachmentDocumentIds: [sent],
      });
      await expect(documents.discardUnsentChatUpload(as(assignee), sent)).rejects.toMatchObject({ statusCode: 400 });
      expect(await statusOf(sent)).not.toBe('archived');

      const old = await upload(project, assignee, 3);
      await expect(documents.discardUnsentChatUpload(as(assignee), old)).rejects.toMatchObject({ statusCode: 400 });
      expect(await statusOf(old)).not.toBe('archived');

      const mine = await upload(project, assignee);
      await expect(documents.discardUnsentChatUpload(as(outsider), mine)).rejects.toBeDefined();
      expect(await statusOf(mine)).not.toBe('archived');
    });
  });

  it('tenant chưa chạy migration 0044: chấm đỏ dự án, danh sách trao đổi, dòng thời gian, luồng và nhắc tên vẫn chạy, không lọc mốc', async () => {
    const project = await newProject('QA-CL7', 'Thiếu bảng');
    const task = await work(project, 'Việc thiếu bảng');
    await say(task.id, project, owner, 'một', [assignee]);
    await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs RENAME TO chat_channel_prefs_off');
    // Kiểm tra schema được nhớ theo DB trong tiến trình: giả "chưa migrate" thì xoá phần đã nhớ, trả bảng xong xoá lại.
    resetSchemaProbeCache();
    try {
      expect((await store.chat.unreadByProject(tenantId, project, assignee)).find((row) => row.entityId === task.id)?.unread).toBe(1);
      expect(
        (await service.projectFeed(as(assignee), project, 1, 10, {})).items.find((item) => item.workItemId === task.id),
      ).toMatchObject({ messageCount: 1 });
      expect((await service.projectTimeline(as(assignee), project)).items).toHaveLength(1);
      expect((await service.projectFeedThread(as(assignee), project, task.id)).messages).toHaveLength(1);
      expect((await store.myWork.mentions(tenantId, assignee, 50)).some((mention) => mention.excerpt === 'một')).toBe(true);
    } finally {
      await pool.query('ALTER TABLE workspace_schema.chat_channel_prefs_off RENAME TO chat_channel_prefs');
      resetSchemaProbeCache();
    }
  });
});
