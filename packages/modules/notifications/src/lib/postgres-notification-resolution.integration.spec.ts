import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { Pool } from 'pg';
import { DEFAULT_NOTIFICATION_POLICIES, DEFAULT_NOTIFICATION_RESOLUTIONS } from './notification-catalog.js';
import { NotificationPolicyRegistry, NotificationResolutionRegistry, type RecipientDirectory } from './notification-policy.js';
import { PostgresNotificationStore } from './postgres-notification-store.js';

const integration = process.env.NOTIFICATIONS_TEST_ADMIN_URL ? describe : describe.skip;

/**
 * Việc đã xong (đơn đã duyệt, hồ sơ kết thúc hoặc sang lượt khác, công việc hoàn thành) thì thông báo "cần xử lý" của nó biến khỏi
 * chuông của MỌI người nhận, số chưa đọc giảm đúng; thông báo kết quả của người nộp ở lại. Đi đúng đường của notification-worker:
 * chính sách trong catalog dựng thông báo, luật `NotificationResolutionRule` trong catalog đóng nó.
 */
integration('Đóng thông báo cần xử lý khi việc đã xong (PostgreSQL)', () => {
  const databaseName = `notification_test_${randomUUID().replace(/-/g, '')}`;
  const tenantId = randomUUID();
  const users = { an: randomUUID(), binh: randomUUID(), chi: randomUUID(), dung: randomUUID() };
  const policies = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
  const resolutions = new NotificationResolutionRegistry(DEFAULT_NOTIFICATION_RESOLUTIONS);
  // Người giữ quyền duyệt toàn tenant: Dũng.
  const directory: RecipientDirectory = {
    usersWithPermission: async () => [users.dung],
    activeUsers: async (ids) => ids,
  };
  let admin: Pool;
  let pool: Pool;
  let store: PostgresNotificationStore;

  beforeAll(async () => {
    const adminUrl = new URL(process.env.NOTIFICATIONS_TEST_ADMIN_URL as string);
    if (!['localhost', '127.0.0.1'].includes(adminUrl.hostname)) throw new Error('Use a local disposable PostgreSQL server');
    admin = new Pool({ connectionString: adminUrl.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    adminUrl.pathname = `/${databaseName}`;
    pool = new Pool({ connectionString: adminUrl.toString() });
    const root = resolve(__dirname, '../../../../..');
    for (const path of ['migrations/tenant/core/0001-core-schema.sql', 'migrations/tenant/core/0008-notifications.sql', 'migrations/tenant/core/0050-notification-pending-resolutions.sql']) {
      await pool.query(await readFile(resolve(root, path), 'utf8'));
    }
    for (const [key, id] of Object.entries(users)) {
      await pool.query(
        `INSERT INTO core_schema.users (id, username, full_name, email, password_hash) VALUES ($1, $2, $2, $3, 'test')`,
        [id, key, `${key}@test.local`],
      );
    }
    store = new PostgresNotificationStore(pool);
  });

  afterAll(async () => {
    await pool?.end();
    if (!/^notification_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Unsafe test database name');
    await admin?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.end();
  });

  let clock = Date.parse('2026-12-01T08:00:00.000Z');
  /** Mỗi sự kiện sau sự kiện trước một phút, như thứ tự thật. */
  const envelope = (type: string, payload: Record<string, unknown>, occurredAt = new Date((clock += 60_000))): IntegrationEventEnvelope => ({
    id: randomUUID(),
    type,
    version: 1,
    occurredAt: occurredAt.toISOString(),
    tenantId,
    source: 'test',
    correlationId: randomUUID(),
    payload,
  });

  /** Như NotificationProcessor.handle(): đóng thông báo cũ (nếu có luật) rồi dựng thông báo mới từ chính sách. */
  async function deliver(event: IntegrationEventEnvelope): Promise<{ removed: number }> {
    const closed = await close(event);
    const resolved = await policies.resolve(event, directory);
    if (!resolved) return closed;
    for (const userId of resolved.recipients) {
      await store.process(
        {
          id: event.id,
          tenantId,
          userId,
          type: event.type,
          version: event.version,
          occurredAt: event.occurredAt,
          sourceType: resolved.template.sourceType,
          sourceId: resolved.template.sourceId,
          title: resolved.template.title,
          body: resolved.template.body,
          ...(resolved.template.deepLink ? { deepLink: resolved.template.deepLink } : {}),
          data: { eventType: event.type, correlationId: event.correlationId, ...(resolved.template.data ?? {}) },
        },
        {
          module: resolved.policy.module,
          category: resolved.policy.category,
          priority: resolved.policy.priority,
          feedEnabled: true,
          toastEnabled: true,
          ...(resolved.aggregationKey ? { aggregationKey: resolved.aggregationKey } : {}),
          ...(resolved.aggregationWindowMinutes ? { aggregationWindowMinutes: resolved.aggregationWindowMinutes } : {}),
        },
      );
    }
    return closed;
  }

  /** Như NotificationProcessor.resolve(). */
  async function close(event: IntegrationEventEnvelope): Promise<{ removed: number }> {
    const rule = resolutions.find(event.type, event.version);
    const payload = event.payload as Record<string, unknown>;
    if (!rule || !(rule.when?.(payload) ?? true)) return { removed: 0 };
    let removed = 0;
    for (const group of rule.resolutions(payload)) {
      const result = await store.resolveByEntity(tenantId, {
        module: rule.module,
        entity: group.entity,
        entityId: group.entityId,
        ...(group.kinds ? { kinds: group.kinds } : {}),
        ...(group.keepCurrentEvent ? { exceptEventId: event.id } : {}),
        ...(group.userIds ? { userIds: group.userIds } : {}),
        notAfter: event.occurredAt,
      });
      removed += result.removed;
    }
    return { removed };
  }

  const titlesOf = async (userId: string) =>
    (await pool.query<{ title: string }>(`SELECT title FROM notification_schema.notifications WHERE user_id = $1 ORDER BY created_at, id`, [userId])).rows.map(
      (row) => row.title,
    );

  const unreadOf = async (userId: string) => (await store.summary(userId)).unreadCount;

  const approvalRequested = (requestId: string) =>
    envelope('hrm.approval.requested', {
      requestId,
      requestKind: 'leave',
      approvalPermissions: ['hrm.request.approve.all', 'hrm.manage'],
      recipientUserIds: [users.an, users.binh],
      summary: 'Đơn nghỉ phép của Chi đang chờ bạn phê duyệt.',
      actorUserId: users.chi,
    });

  const statusChanged = (requestId: string, status: string) =>
    envelope('hrm.request.status-changed', { requestId, requestKind: 'LEAVE', requesterUserId: users.chi, status });

  it('đơn HRM đã duyệt: thông báo cần duyệt của MỌI người được giao biến khỏi chuông, số chưa đọc giảm, thông báo kết quả của người nộp ở lại', async () => {
    const requestId = randomUUID();
    const otherRequest = randomUUID();
    await deliver(approvalRequested(requestId));
    await deliver(approvalRequested(otherRequest));
    // Người nộp nhận kết quả của một đơn cũ (đã duyệt): thông báo kết quả, không phải việc cần làm.
    await deliver(statusChanged(randomUUID(), 'APPROVED'));
    for (const userId of [users.an, users.binh, users.dung]) {
      expect(await titlesOf(userId)).toEqual(['Có yêu cầu cần phê duyệt', 'Có yêu cầu cần phê duyệt']);
      expect(await unreadOf(userId)).toBe(2);
    }
    // An đã đọc thông báo của đơn này nhưng chưa xử lý: đọc rồi không làm số chưa đọc giảm lần nữa.
    const [first] = (await pool.query<{ id: string }>(`SELECT id FROM notification_schema.notifications WHERE user_id = $1 AND source_id LIKE $2`, [users.an, `${requestId}:%`])).rows;
    await store.setRead(tenantId, users.an, first.id, true);
    expect(await unreadOf(users.an)).toBe(1);

    // Đơn được duyệt bằng đường khác (không qua thông báo): sự kiện đổi trạng thái đóng thông báo của đơn đó.
    const approved = statusChanged(requestId, 'APPROVED');
    await expect(deliver(approved)).resolves.toEqual({ removed: 3 });

    for (const userId of [users.an, users.binh, users.dung]) expect(await titlesOf(userId)).toEqual(['Có yêu cầu cần phê duyệt']);
    expect(await unreadOf(users.an)).toBe(1);
    expect(await unreadOf(users.binh)).toBe(1);
    expect(await unreadOf(users.dung)).toBe(1);
    // Người nộp: kết quả đơn cũ + kết quả đơn này đều còn (không gắn dấu cần xử lý).
    expect(await titlesOf(users.chi)).toEqual(['Trạng thái yêu cầu đã thay đổi', 'Trạng thái yêu cầu đã thay đổi']);
    expect(await unreadOf(users.chi)).toBe(2);

    // Sự kiện cho máy khách: mỗi người một `notification.summary-updated` mang id thông báo đã xoá và số chưa đọc mới.
    const events = await pool.query<{ payload: { summary: { unreadCount: number }; removedNotificationIds?: string[] } }>(
      `SELECT payload FROM notification_schema.notification_events
        WHERE user_id = $1 AND event_name = 'notification.summary-updated' ORDER BY sequence DESC LIMIT 1`,
      [users.binh],
    );
    expect(events.rows[0].payload.summary.unreadCount).toBe(1);
    expect(events.rows[0].payload.removedNotificationIds).toHaveLength(1);
    // Bản ghi sự kiện "created" của thông báo đã xoá cũng không còn (không đồng bộ lại thông báo đã mất).
    const orphan = await pool.query(
      `SELECT 1 FROM notification_schema.notification_events e
        WHERE e.user_id = $1 AND e.event_name = 'notification.created' AND e.payload->'notification'->>'sourceId' LIKE $2`,
      [users.binh, `${requestId}:%`],
    );
    expect(orphan.rowCount).toBe(0);

    // Giao lại sự kiện: không còn gì khớp, không đổi gì, không phát thêm.
    const before = await store.summary(users.binh);
    await expect(close(approved)).resolves.toEqual({ removed: 0 });
    expect(await store.summary(users.binh)).toEqual(before);
  });

  it('đơn cần tất cả cùng duyệt: người duyệt phần mình chỉ mất thông báo của chính mình, người còn lại vẫn giữ', async () => {
    const requestId = randomUUID();
    await deliver(approvalRequested(requestId));
    const anBefore = await unreadOf(users.an);
    const binhBefore = await unreadOf(users.binh);
    await expect(close(envelope('hrm.approval.part-done', { requestId, userIds: [users.an] }))).resolves.toEqual({ removed: 1 });
    expect(await unreadOf(users.an)).toBe(anBefore - 1);
    expect(await unreadOf(users.binh)).toBe(binhBefore);
    const left = await pool.query(`SELECT user_id FROM notification_schema.notifications WHERE source_id LIKE $1 ORDER BY user_id`, [`${requestId}:%`]);
    expect(left.rows.map((row) => row.user_id)).not.toContain(users.an);
    expect(left.rows.map((row) => row.user_id)).toContain(users.binh);
    // Đơn xong sau đó: thông báo còn lại của người khác cũng biến mất.
    await expect(close(statusChanged(requestId, 'APPROVED'))).resolves.toEqual({ removed: left.rowCount });
  });

  it('đơn từ chối hoặc huỷ cũng đóng thông báo; đơn chỉ đổi sang trạng thái chưa xong thì không', async () => {
    const requestId = randomUUID();
    await deliver(approvalRequested(requestId));
    const before = await unreadOf(users.binh);
    await expect(deliver(statusChanged(requestId, 'PENDING'))).resolves.toEqual({ removed: 0 });
    await expect(deliver(statusChanged(requestId, 'PEER_CONFIRMED'))).resolves.toEqual({ removed: 0 });
    expect(await unreadOf(users.binh)).toBe(before);
    await expect(deliver(statusChanged(requestId, 'REJECTED'))).resolves.toEqual({ removed: 3 });
    expect(await unreadOf(users.binh)).toBe(before - 1);

    const cancelled = randomUUID();
    await deliver(approvalRequested(cancelled));
    await expect(deliver(statusChanged(cancelled, 'CANCELLED'))).resolves.toEqual({ removed: 3 });
  });

  it('đơn hủy phê duyệt rồi nộp lại: lần chờ duyệt mới không bị sự kiện đóng cũ xoá (giao lại muộn)', async () => {
    const requestId = randomUUID();
    await deliver(approvalRequested(requestId));
    const approved = statusChanged(requestId, 'APPROVED');
    await deliver(approved);
    // Hủy phê duyệt: đơn về chờ duyệt và báo người duyệt lần nữa.
    await deliver(approvalRequested(requestId));
    expect((await titlesOf(users.binh)).filter((title) => title === 'Có yêu cầu cần phê duyệt').length).toBeGreaterThanOrEqual(1);
    const stillThere = await unreadOf(users.binh);
    // Sự kiện duyệt lần trước bị giao lại muộn: thông báo sinh sau nó giữ nguyên.
    await expect(close(approved)).resolves.toEqual({ removed: 0 });
    expect(await unreadOf(users.binh)).toBe(stillThere);
  });

  it('bình luận của người nộp trên đơn chờ duyệt cũng đóng khi đơn xong', async () => {
    const requestId = randomUUID();
    await deliver(
      envelope('hrm.request.comment.to-approvers', {
        requestId,
        commentId: randomUUID(),
        approvalPermissions: ['hrm.request.approve.all'],
        recipientUserIds: [users.an],
        summary: 'Chi đã phản hồi trên đơn chờ duyệt.',
        actorUserId: users.chi,
      }),
    );
    expect(await titlesOf(users.an)).toContain('Người gửi đã phản hồi trên đơn chờ duyệt');
    const before = await unreadOf(users.an);
    await expect(deliver(statusChanged(requestId, 'APPROVED'))).resolves.toEqual({ removed: 2 });
    expect(await titlesOf(users.an)).not.toContain('Người gửi đã phản hồi trên đơn chờ duyệt');
    expect(await unreadOf(users.an)).toBe(before - 1);
  });

  describe('hồ sơ quy trình', () => {
    const assignment = (instanceId: string, stepInstanceId: string, assignees: readonly string[]) =>
      envelope('procedure.assignment.created', {
        instanceId,
        instanceCode: 'PR-1',
        stepInstanceId,
        title: `Mua vật tư · ${stepInstanceId}`,
        assigneeUserIds: assignees,
        assignments: [],
        actorUserId: users.chi,
      });

    it('sang bước kế: việc của bước trước biến mất (kể cả khi cùng người giữ bước kế), thông báo của bước mới ở lại; hồ sơ khác không bị đụng', async () => {
      const instanceId = randomUUID();
      const unrelated = randomUUID();
      await deliver(assignment(unrelated, 'a', [users.an]));
      await deliver(assignment(instanceId, 'step-1', [users.an, users.binh]));
      expect(await unreadOf(users.an)).toBeGreaterThanOrEqual(2);
      const anBefore = (await titlesOf(users.an)).length;

      // Bước 2 giao cho An (đã giữ bước 1) và Dũng.
      await expect(deliver(assignment(instanceId, 'step-2', [users.an, users.dung]))).resolves.toEqual({ removed: 2 });
      // An: mất thông báo bước 1, có thông báo bước 2 (và vẫn giữ của hồ sơ khác). Bình: mất hẳn.
      expect((await titlesOf(users.an)).length).toBe(anBefore);
      const remaining = await pool.query<{ source_id: string }>(
        `SELECT source_id FROM notification_schema.notifications WHERE user_id = $1 AND data->>'pendingRef' = $2`,
        [users.an, `procedure_instance:${instanceId}`],
      );
      expect(remaining.rows.map((row) => row.source_id.split(':')[1])).toEqual(['step-2']);
      const binh = await pool.query(`SELECT 1 FROM notification_schema.notifications WHERE user_id = $1 AND data->>'pendingRef' = $2`, [
        users.binh,
        `procedure_instance:${instanceId}`,
      ]);
      expect(binh.rowCount).toBe(0);
      const dung = await pool.query(`SELECT 1 FROM notification_schema.notifications WHERE user_id = $1 AND data->>'pendingRef' = $2`, [
        users.dung,
        `procedure_instance:${instanceId}`,
      ]);
      expect(dung.rowCount).toBe(1);
    });

    it('hồ sơ kết thúc (hoàn tất, từ chối, huỷ): mọi thông báo cần xử lý của hồ sơ biến mất (đến lượt, đầu việc, nhắc hạn); thông báo kết quả của người tạo ở lại', async () => {
      const instanceId = randomUUID();
      await deliver(assignment(instanceId, 'step-1', [users.an]));
      await deliver(
        envelope('procedure.subtask.assigned', {
          instanceId,
          instanceCode: 'PR-2',
          title: 'Mua vật tư',
          stepName: 'Soạn',
          subtaskCount: 1,
          subtaskTitles: ['Báo giá'],
          recipientUserIds: [users.binh],
          actorUserId: users.chi,
        }),
      );
      await deliver(
        envelope('procedure.sla.warning', {
          instanceId,
          instanceCode: 'PR-2',
          title: 'Mua vật tư',
          stepInstanceId: 'step-1',
          stepName: 'Soạn',
          assigneeUserId: users.an,
          dueAt: '2026-12-05T08:00:00.000Z',
        }),
      );
      expect(await pool.query(`SELECT 1 FROM notification_schema.notifications WHERE data->>'pendingRef' = $1`, [`procedure_instance:${instanceId}`])).toHaveProperty(
        'rowCount',
        3,
      );
      // An có hai dòng (đến lượt, nhắc hạn), Bình một dòng (đầu việc).
      const anBefore = await unreadOf(users.an);
      const binhBefore = await unreadOf(users.binh);

      const done = envelope('procedure.instance.completed', {
        instanceId,
        instanceCode: 'PR-2',
        title: 'Mua vật tư',
        status: 'rejected',
        requesterUserId: users.chi,
        actorId: users.an,
        recipientUserIds: [],
      });
      const outcome = await deliver(done);
      expect(outcome.removed).toBe(3);
      expect(await pool.query(`SELECT 1 FROM notification_schema.notifications WHERE data->>'pendingRef' = $1`, [`procedure_instance:${instanceId}`])).toHaveProperty(
        'rowCount',
        0,
      );
      expect(await unreadOf(users.an)).toBe(anBefore - 2);
      expect(await unreadOf(users.binh)).toBe(binhBefore - 1);
      // Người tạo hồ sơ nhận "Hồ sơ bị từ chối": kết quả, không bị xoá.
      expect(await titlesOf(users.chi)).toContain('Hồ sơ bị từ chối');
      await expect(close(done)).resolves.toEqual({ removed: 0 });
    });
  });

  describe('công việc Workspace', () => {
    it('công việc hoàn thành, huỷ hoặc huỷ hiệu lực: thông báo "bạn có công việc mới" biến mất; người giao nhận "đã hoàn thành" thì giữ', async () => {
      for (const [type, extra] of [
        ['workspace.work-item.completed', { recipientUserIds: [users.chi, users.an] }],
        ['workspace.work-item.cancelled', {}],
        ['workspace.work_item.reversed', { recipientUserIds: [users.chi], workItemCode: 'WI-1', reason: 'sai' }],
      ] as const) {
        const workItemId = randomUUID();
        await deliver(envelope('workspace.work-item.assigned', { workItemId, projectId: randomUUID(), title: 'Làm báo cáo', assigneeUserId: users.an, actorUserId: users.chi }));
        expect(await titlesOf(users.an)).toContain('Bạn có công việc mới');
        const before = await unreadOf(users.an);
        const outcome = await deliver(envelope(type, { workItemId, projectId: randomUUID(), title: 'Làm báo cáo', code: 'WI-1', actorUserId: users.binh, ...extra }));
        expect(outcome.removed).toBe(1);
        expect(await unreadOf(users.an)).toBeLessThanOrEqual(before);
        const left = await pool.query(`SELECT 1 FROM notification_schema.notifications WHERE data->>'pendingRef' = $1`, [`workspace_work_item:${workItemId}`]);
        expect(left.rowCount).toBe(0);
      }
      expect(await titlesOf(users.chi)).toContain('Công việc đã hoàn thành');
    });

    it('việc giao lẻ: nhận việc → gửi duyệt → trả lại → hoàn thành; mỗi bước đóng việc của lượt trước, thông báo kết quả ở lại', async () => {
      const taskId = randomUUID();
      const task = { taskId, code: 'T-1', title: 'Việc lẻ', actorUserId: users.chi };
      const pendingOf = async (userId: string) =>
        (
          await pool.query<{ kind: string }>(
            `SELECT data->>'pendingKind' AS kind FROM notification_schema.notifications WHERE user_id = $1 AND data->>'pendingRef' = $2`,
            [userId, `workspace_task:${taskId}`],
          )
        ).rows.map((row) => row.kind);

      await deliver(envelope('workspace.standalone-task.assigned', { ...task, recipientUserIds: [users.an] }));
      expect(await pendingOf(users.an)).toEqual(['assigned']);

      await deliver(envelope('workspace.standalone-task.review-requested', { ...task, recipientUserIds: [users.binh], actorUserId: users.an }));
      expect(await pendingOf(users.an)).toEqual([]);
      expect(await pendingOf(users.binh)).toEqual(['review']);

      await deliver(envelope('workspace.standalone-task.returned', { ...task, recipientUserIds: [users.an], actorUserId: users.binh, note: 'Làm lại phần 2' }));
      expect(await pendingOf(users.binh)).toEqual([]);
      expect(await pendingOf(users.an)).toEqual(['returned']);

      await deliver(envelope('workspace.standalone-task.review-requested', { ...task, recipientUserIds: [users.binh], actorUserId: users.an }));
      expect(await pendingOf(users.an)).toEqual([]);
      expect(await pendingOf(users.binh)).toEqual(['review']);

      await deliver(envelope('workspace.standalone-task.completed', { ...task, recipientUserIds: [users.chi, users.an], actorUserId: users.binh }));
      expect(await pendingOf(users.binh)).toEqual([]);
      expect(await pendingOf(users.an)).toEqual([]);
      expect(await titlesOf(users.chi)).toContain('Công việc đã được duyệt hoàn thành');
    });
  });

  it('chỉ xoá đúng loại việc khi luật chỉ định `kinds`, và đúng module', async () => {
    const instanceId = randomUUID();
    await deliver(
      envelope('procedure.assignment.created', { instanceId, stepInstanceId: 's1', title: 'Hồ sơ · s1', assigneeUserIds: [users.dung], assignments: [], actorUserId: users.chi }),
    );
    await deliver(
      envelope('procedure.subtask.assigned', { instanceId, title: 'Hồ sơ', subtaskCount: 1, subtaskTitles: ['A'], recipientUserIds: [users.dung], actorUserId: users.chi }),
    );
    const wrongModule = await store.resolveByEntity(tenantId, { module: 'workspace', entity: 'procedure_instance', entityId: instanceId });
    expect(wrongModule).toEqual({ removed: 0, users: 0 });
    const onlySubtask = await store.resolveByEntity(tenantId, { module: 'procedure', entity: 'procedure_instance', entityId: instanceId, kinds: ['subtask'] });
    expect(onlySubtask).toEqual({ removed: 1, users: 1 });
    const rest = await store.resolveByEntity(tenantId, { module: 'procedure', entity: 'procedure_instance', entityId: instanceId });
    expect(rest).toEqual({ removed: 1, users: 1 });
    await expect(store.resolveByEntity(tenantId, { module: 'procedure', entity: '', entityId: instanceId })).rejects.toThrow(TypeError);
  });

  it('đồng bộ sau khi xoá: máy khách hỏi lại theo số thứ tự nhận được sự kiện xoá và số chưa đọc đúng', async () => {
    const requestId = randomUUID();
    await deliver(approvalRequested(requestId));
    const known = await store.summary(users.binh);
    await deliver(statusChanged(requestId, 'APPROVED'));
    const sync = await store.sync(users.binh, known.lastSequence);
    expect(sync.resetRequired).toBe(false);
    const update = sync.events.find((event) => event.event === 'notification.summary-updated');
    expect(update?.data).toMatchObject({ summary: { unreadCount: known.unreadCount - 1 }, removedNotificationIds: [expect.any(String)] });
    expect(sync.summary.unreadCount).toBe(known.unreadCount - 1);
  });

  describe('sự kiện "việc xong" tới trước hoặc cùng lúc với sự kiện "cần xử lý" (sự cố 14/12/2026)', () => {
    const pendingOf = async (ref: string) =>
      (await pool.query<{ user_id: string }>(`SELECT user_id FROM notification_schema.notifications WHERE data->>'pendingRef' = $1`, [ref])).rows.map(
        (row) => row.user_id,
      );

    it('đơn đã duyệt được xử lý TRƯỚC sự kiện cần duyệt (phát bù đảo thứ tự): không tạo thông báo cần duyệt nào', async () => {
      const requestId = randomUUID();
      const requested = approvalRequested(requestId);
      const approved = statusChanged(requestId, 'APPROVED');
      await deliver(approved);
      await deliver(requested);
      expect(await pendingOf(`hrm_request:${requestId}`)).toEqual([]);
      // Đơn mở lại sau đó (huỷ phê duyệt) và lại cần duyệt: sự kiện MỚI hơn dấu nên vẫn tạo.
      await deliver(approvalRequested(requestId));
      expect((await pendingOf(`hrm_request:${requestId}`)).sort()).toEqual([users.an, users.binh, users.dung].sort());
    });

    it('hai sự kiện của cùng đơn chạy song song nhiều lần: không bao giờ còn thông báo cần duyệt sót', async () => {
      for (let round = 0; round < 8; round += 1) {
        const requestId = randomUUID();
        const requested = approvalRequested(requestId);
        const approved = statusChanged(requestId, 'APPROVED');
        await Promise.all([deliver(requested), deliver(approved)]);
        expect(await pendingOf(`hrm_request:${requestId}`)).toEqual([]);
      }
    });

    it('đơn cần tất cả cùng duyệt: dấu "đã duyệt phần mình" chỉ chặn thông báo của chính người đó', async () => {
      const requestId = randomUUID();
      const requested = approvalRequested(requestId);
      const partDone = envelope('hrm.approval.part-done', { requestId, userIds: [users.an] });
      await deliver(partDone);
      await deliver(requested);
      expect((await pendingOf(`hrm_request:${requestId}`)).sort()).toEqual([users.binh, users.dung].sort());
    });

    it('hồ sơ sang lượt mới được xử lý trước lượt cũ: lượt cũ tới muộn không tạo thông báo, lượt mới vẫn còn', async () => {
      const instanceId = randomUUID();
      const stepOne = envelope('procedure.assignment.created', { instanceId, stepInstanceId: 'b1', title: 'Hồ sơ · b1', assigneeUserIds: [users.an], assignments: [], actorUserId: users.chi });
      const stepTwo = envelope('procedure.assignment.created', { instanceId, stepInstanceId: 'b2', title: 'Hồ sơ · b2', assigneeUserIds: [users.binh], assignments: [], actorUserId: users.chi });
      await deliver(stepTwo);
      await deliver(stepOne);
      expect(await pendingOf(`procedure_instance:${instanceId}`)).toEqual([users.binh]);
    });
  });
});

