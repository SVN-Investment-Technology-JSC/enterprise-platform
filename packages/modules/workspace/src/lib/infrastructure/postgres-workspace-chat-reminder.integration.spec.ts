import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool, resetSchemaProbeCache } from '@enterprise-platform/adapter-database';
import { WORKSPACE_CHAT_REMINDER_DUE_EVENT, type WorkspaceChatReminderDuePayload } from '@enterprise-platform/contracts-workspace';
import { ProjectService } from '../application/project.service.js';
import { WorkItemService } from '../application/work-item.service.js';
import { WorkspaceChatReminderService } from '../application/workspace-chat-reminder.service.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { PostgresWorkspaceChatReminderStore } from './postgres-workspace-chat-reminder.store.js';
import { PostgresWorkspaceStore } from './postgres-workspace-store.js';
import { sweepWorkspaceChatReminders, workspaceChatReminderReady } from './workspace-chat-reminder-sweep.js';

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

const HOUR = 60 * 60 * 1000;

/** Nhắc hẹn trong trao đổi công việc/dự án: SQL thật (PostgreSQL), quyền, bộ quét và chịu bảng chưa có. */
integration('Workspace: nhắc hẹn trong trao đổi công việc và trao đổi chung của dự án (PostgreSQL)', () => {
  const databaseName = 'ws_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const [owner, member, manager, viewer, outsider] = Array.from({ length: 5 }, () => randomUUID());
  const baseActor: WorkspaceActor = {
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
  let workItemId: string;
  const clock = new Date('2026-12-01T01:00:00.000Z');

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
    projectId = (await store.project.create(tenantId, owner, { code: 'QA-NH', name: 'Nhắc hẹn' } as never)).id;
    await store.member.replaceAll(tenantId, projectId, owner, [
      { userId: owner, role: 'owner' },
      { userId: manager, role: 'manager' },
      { userId: member, role: 'member' },
      { userId: viewer, role: 'viewer' },
    ]);
    workItemId = (await items.create(as(owner), { projectId, title: 'Báo giá', assigneeUserId: member } as never)).id;
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      if (!/^ws_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  const as = (userId: string): WorkspaceActor => ({ ...baseActor, userId, displayName: `Người ${userId.slice(0, 4)}` });
  const service = () =>
    new WorkspaceChatReminderService(
      new PostgresWorkspaceChatReminderStore(async () => pool),
      store,
      new ProjectService(store),
      () => clock,
    );
  const at = (hoursFromNow: number) => new Date(clock.getTime() + hoursFromNow * HOUR).toISOString();
  const outbox = async () =>
    (
      await pool.query<{ payload: { payload: WorkspaceChatReminderDuePayload } }>(
        `SELECT payload FROM integration_schema.outbox_events WHERE event_type = $1 ORDER BY occurred_at, id`,
        [WORKSPACE_CHAT_REMINDER_DUE_EVENT],
      )
    ).rows.map((row) => row.payload.payload);

  it('tạo, xem, sửa, đánh dấu hoàn thành và xoá nhắc hẹn của một công việc', async () => {
    const created = await service().create(as(member), 'work_item', workItemId, { title: '  Gửi báo giá  ', remindAt: at(2) });
    expect(created).toMatchObject({ title: 'Gửi báo giá', conversationId: workItemId, audience: 'SELF', repeat: 'NONE', done: false, fired: false, canManage: true });
    const list = await service().list(as(member), 'work_item', workItemId);
    expect(list.reminders.map((entry) => entry.id)).toEqual([created.id]);

    const edited = await service().update(as(member), created.id, { title: 'Gửi báo giá bản 2', repeat: 'WEEKLY' });
    expect(edited).toMatchObject({ title: 'Gửi báo giá bản 2', repeat: 'WEEKLY' });
    expect((await service().update(as(member), created.id, { done: true })).done).toBe(true);
    await service().remove(as(member), created.id);
    expect((await service().list(as(member), 'work_item', workItemId)).reminders).toEqual([]);
  });

  it('nhắc "chỉ mình tôi" không lộ cho người khác; nhắc cho mọi người thì thành viên dự án đều thấy', async () => {
    const mine = await service().create(as(member), 'work_item', workItemId, { title: 'Việc riêng', remindAt: at(3) });
    const shared = await service().create(as(member), 'work_item', workItemId, { title: 'Họp cả nhóm', remindAt: at(4), audience: 'ALL' });
    expect((await service().list(as(owner), 'work_item', workItemId)).reminders.map((entry) => entry.id)).toEqual([shared.id]);
    expect((await service().list(as(member), 'work_item', workItemId)).reminders.map((entry) => entry.id).sort()).toEqual([mine.id, shared.id].sort());
    // Nhắc riêng của người khác coi như không tồn tại, kể cả khi đánh dấu hoàn thành hay xoá.
    await expect(service().update(as(owner), mine.id, { done: true })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service().remove(as(owner), mine.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('người ngoài dự án nhận 403; người chỉ xem không tạo được nhưng đánh dấu hoàn thành được', async () => {
    await expect(service().list(as(outsider), 'work_item', workItemId)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service().create(as(outsider), 'work_item', workItemId, { title: 'x', remindAt: at(1) })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service().create(as(viewer), 'work_item', workItemId, { title: 'x', remindAt: at(1) })).rejects.toMatchObject({ statusCode: 403 });
    const shared = await service().create(as(member), 'project', projectId, { title: 'Báo cáo tuần', remindAt: at(5), audience: 'ALL' });
    expect((await service().update(as(viewer), shared.id, { done: true })).done).toBe(true);
    await expect(service().update(as(viewer), shared.id, { title: 'đổi tên' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('chỉ người tạo hoặc người quản lý dự án sửa và xoá được nhắc của người khác', async () => {
    const shared = await service().create(as(member), 'project', projectId, { title: 'Nộp báo cáo', remindAt: at(6), audience: 'ALL' });
    const bystander = randomUUID();
    await store.member.replaceAll(tenantId, projectId, owner, [
      { userId: owner, role: 'owner' },
      { userId: manager, role: 'manager' },
      { userId: member, role: 'member' },
      { userId: viewer, role: 'viewer' },
      { userId: bystander, role: 'member' },
    ]);
    await expect(service().update(as(bystander), shared.id, { title: 'đổi' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service().remove(as(bystander), shared.id)).rejects.toMatchObject({ statusCode: 403 });
    const seen = (await service().list(as(bystander), 'project', projectId)).reminders.find((entry) => entry.id === shared.id);
    expect(seen?.canManage).toBe(false);
    expect((await service().update(as(manager), shared.id, { title: 'Nộp báo cáo tháng' })).title).toBe('Nộp báo cáo tháng');
    await service().remove(as(manager), shared.id);
  });

  it('kiểm tra đầu vào: giờ quá khứ, quá xa, tin không thuộc cuộc trò chuyện, id sai', async () => {
    await expect(service().create(as(member), 'work_item', workItemId, { title: 'x', remindAt: at(-1) })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service().create(as(member), 'work_item', workItemId, { title: 'x', remindAt: at(24 * 365 * 6) })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service().create(as(member), 'work_item', workItemId, { title: '   ', remindAt: at(1) })).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      service().create(as(member), 'work_item', workItemId, { title: 'x', remindAt: at(1), messageId: randomUUID() }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(service().create(as(member), 'task', workItemId, { title: 'x', remindAt: at(1) })).rejects.toMatchObject({ statusCode: 400 });
    // Nhắc lặp có giờ gốc đã qua: bắt đầu từ lần kế tiếp.
    const repeating = await service().create(as(member), 'work_item', workItemId, { title: 'Hằng ngày', remindAt: at(-30), repeat: 'DAILY' });
    expect(new Date(repeating.remindAt).getTime()).toBeGreaterThan(clock.getTime());
    await service().remove(as(member), repeating.id);
  });

  it('gắn nhắc vào một tin của đúng cuộc trò chuyện', async () => {
    const channel = await store.chat.ensureChannel(tenantId, member, { entityType: 'work_item', entityId: workItemId, projectId });
    const message = await store.chat.sendMessage(tenantId, member, { channelId: channel.id, body: 'Anh gửi báo giá giúp em', mentions: [] });
    const reminder = await service().create(as(member), 'work_item', workItemId, { title: 'Gửi báo giá', remindAt: at(7), messageId: message.id });
    expect(reminder.messageId).toBe(message.id);
    await service().remove(as(member), reminder.id);
  });

  it('mỗi công việc/dự án tối đa 100 nhắc chưa hoàn thành', async () => {
    const other = (await items.create(as(owner), { projectId, title: 'Việc đầy nhắc', assigneeUserId: member } as never)).id;
    for (let index = 0; index < 100; index += 1) {
      await pool.query(
        `INSERT INTO workspace_schema.chat_reminders (entity_type, entity_id, project_id, title, anchor_at, remind_at, created_by)
         VALUES ('work_item', $1, $2, $3, $4, $4, $5)`,
        [other, projectId, `Nhắc ${index}`, at(10), member],
      );
    }
    await expect(service().create(as(member), 'work_item', other, { title: 'Nhắc thứ 101', remindAt: at(11) })).rejects.toMatchObject({ statusCode: 409 });
    // Hoàn thành một nhắc thì có chỗ cho nhắc mới.
    await pool.query(`UPDATE workspace_schema.chat_reminders SET done_at = now() WHERE entity_id = $1 AND title = 'Nhắc 0'`, [other]);
    await expect(service().create(as(member), 'work_item', other, { title: 'Nhắc thứ 101', remindAt: at(11) })).resolves.toMatchObject({ title: 'Nhắc thứ 101' });
  });

  describe('bộ quét đến giờ (worker)', () => {
    const idsInOutbox = async () => (await outbox()).map((entry) => entry.reminderId);

    it('ghi một sự kiện outbox cho mỗi nhắc đến giờ: "chỉ mình tôi" cho người tạo, "mọi người" cho thành viên dự án; không gửi lặp', async () => {
      await pool.query(`DELETE FROM integration_schema.outbox_events`);
      await pool.query(`DELETE FROM workspace_schema.chat_reminders`);
      const solo = await service().create(as(member), 'work_item', workItemId, { title: 'Việc riêng', remindAt: at(1) });
      const everyone = await service().create(as(member), 'project', projectId, { title: 'Họp dự án', remindAt: at(1), audience: 'ALL' });
      const later = await service().create(as(member), 'work_item', workItemId, { title: 'Chưa tới giờ', remindAt: at(48) });

      const dueAt = new Date(clock.getTime() + 2 * HOUR);
      expect(await workspaceChatReminderReady(pool)).toBe(true);
      expect((await sweepWorkspaceChatReminders(pool, tenantId, dueAt)).reminders).toBe(2);
      expect((await sweepWorkspaceChatReminders(pool, tenantId, dueAt)).reminders).toBe(0);

      const events = await outbox();
      expect(events.map((entry) => entry.reminderId).sort()).toEqual([solo.id, everyone.id].sort());
      expect(await idsInOutbox()).not.toContain(later.id);
      const soloEvent = events.find((entry) => entry.reminderId === solo.id);
      expect(soloEvent).toMatchObject({
        entityType: 'work_item',
        entityId: workItemId,
        projectId,
        recipientUserIds: [member],
        actorUserId: member,
        deepLink: `/dashboard#chat/work/${workItemId}`,
      });
      expect(soloEvent?.entityLabel).toContain('Báo giá');
      const allEvent = events.find((entry) => entry.reminderId === everyone.id);
      const roster = (await store.member.list(tenantId, projectId)).map((entry) => entry.userId);
      expect(roster.length).toBeGreaterThanOrEqual(4);
      expect([...(allEvent?.recipientUserIds ?? [])].sort()).toEqual([...roster].sort());
      expect(allEvent?.entityLabel).toContain('QA-NH');
      // Nhắc không lặp ở lại trạng thái "đã đến giờ" cho tới khi hoàn thành.
      const listed = await service().list(as(member), 'work_item', workItemId);
      expect(listed.reminders.find((entry) => entry.id === solo.id)?.fired).toBe(true);
    });

    it('nhắc lặp được dời sang lần kế sau bây giờ (không dồn nhiều lần khi worker ngừng lâu)', async () => {
      await pool.query(`DELETE FROM integration_schema.outbox_events`);
      await pool.query(`DELETE FROM workspace_schema.chat_reminders`);
      const daily = await service().create(as(member), 'work_item', workItemId, { title: 'Hằng ngày', remindAt: at(1), repeat: 'DAILY' });
      const lateNow = new Date(clock.getTime() + 5 * 24 * HOUR + 30 * 60 * 1000);
      expect((await sweepWorkspaceChatReminders(pool, tenantId, lateNow)).reminders).toBe(1);
      const row = (await pool.query<{ remind_at: Date; fired_at: Date }>(`SELECT remind_at, fired_at FROM workspace_schema.chat_reminders WHERE id = $1`, [daily.id])).rows[0];
      expect(row.remind_at.getTime()).toBeGreaterThan(lateNow.getTime());
      expect(row.remind_at.getTime() - lateNow.getTime()).toBeLessThanOrEqual(24 * HOUR);
      expect((await sweepWorkspaceChatReminders(pool, tenantId, lateNow)).reminders).toBe(0);
      // Tới lần kế thì gửi tiếp.
      expect((await sweepWorkspaceChatReminders(pool, tenantId, new Date(row.remind_at.getTime() + 60_000))).reminders).toBe(1);
      expect(await idsInOutbox()).toEqual([daily.id, daily.id]);
    });

    it('nhắc đã hoàn thành không gửi; công việc đã xoá thì nhắc được đóng lại, không gửi cho ai', async () => {
      await pool.query(`DELETE FROM integration_schema.outbox_events`);
      await pool.query(`DELETE FROM workspace_schema.chat_reminders`);
      const doneOne = await service().create(as(member), 'project', projectId, { title: 'Đã xong', remindAt: at(1) });
      await service().update(as(member), doneOne.id, { done: true });
      const goneItem = (await items.create(as(owner), { projectId, title: 'Việc sẽ xoá', assigneeUserId: member } as never)).id;
      const orphan = await service().create(as(member), 'work_item', goneItem, { title: 'Nhắc của việc sẽ xoá', remindAt: at(1) });
      await pool.query(`DELETE FROM workspace_schema.work_items WHERE id = $1`, [goneItem]);
      expect((await sweepWorkspaceChatReminders(pool, tenantId, new Date(clock.getTime() + 3 * HOUR))).reminders).toBe(0);
      expect(await outbox()).toEqual([]);
      const closed = (await pool.query<{ done_at: Date | null }>(`SELECT done_at FROM workspace_schema.chat_reminders WHERE id = $1`, [orphan.id])).rows[0];
      expect(closed.done_at).not.toBeNull();
    });
  });

  it('tenant chưa chạy migration 0047: danh sách rỗng, tạo báo 503 tiếng Việt, worker bỏ qua', async () => {
    await pool.query(`ALTER TABLE workspace_schema.chat_reminders RENAME TO chat_reminders_off`);
    // Kiểm tra schema được nhớ theo DB trong tiến trình: giả "chưa migrate" thì xoá phần đã nhớ, trả bảng xong xoá lại.
    resetSchemaProbeCache();
    try {
      expect((await service().list(as(member), 'work_item', workItemId)).reminders).toEqual([]);
      await expect(service().create(as(member), 'work_item', workItemId, { title: 'x', remindAt: at(1) })).rejects.toMatchObject({ statusCode: 503 });
      expect(await workspaceChatReminderReady(pool)).toBe(false);
    } finally {
      await pool.query(`ALTER TABLE workspace_schema.chat_reminders_off RENAME TO chat_reminders`);
      resetSchemaProbeCache();
    }
  });
});
