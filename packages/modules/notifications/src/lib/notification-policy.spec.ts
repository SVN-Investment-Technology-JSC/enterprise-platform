import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  NotificationPolicyRegistry,
  effectiveDelivery,
  type NotificationPolicy,
  type RecipientDirectory,
} from './notification-policy.js';
import { DEFAULT_NOTIFICATION_POLICIES } from './notification-catalog.js';

const event = (payload: Record<string, unknown>): IntegrationEventEnvelope => ({
  id: '10000000-0000-4000-8000-000000000001',
  type: 'workspace.work-item.assigned',
  version: 1,
  occurredAt: '2026-10-01T08:00:00.000Z',
  tenantId: '10000000-0000-4000-8000-000000000002',
  source: 'workspace',
  correlationId: 'work-item-42',
  payload,
});

const policy: NotificationPolicy = {
  eventType: 'workspace.work-item.assigned',
  version: 1,
  module: 'workspace',
  category: 'assignment',
  priority: 'actionable',
  recipients: { kind: 'payload', fields: ['assigneeUserId'] },
  actorField: 'actorUserId',
  template: ({ payload }) => ({
    title: 'Bạn có công việc mới',
    body: String(payload.title),
    deepLink: `/workspace/work-items/${String(payload.workItemId)}`,
    sourceType: 'workspace_work_item',
    sourceId: String(payload.workItemId),
  }),
  aggregation: {
    windowMinutes: 15,
    key: ({ payload }) => `workspace:assignment:${String(payload.projectId)}`,
  },
};

const directory: RecipientDirectory = {
  usersWithPermission: jest.fn(async () => []),
  activeUsers: jest.fn(async (ids) => ids),
};

describe('notification delivery preferences', () => {
  it('keeps required events in feed and toast', () => {
    expect(
      effectiveDelivery('required', { feedEnabled: false, toastEnabled: false }),
    ).toEqual({ feedEnabled: true, toastEnabled: true });
  });

  it('keeps actionable events in feed but allows toast opt-out', () => {
    expect(
      effectiveDelivery('actionable', { feedEnabled: false, toastEnabled: false }),
    ).toEqual({ feedEnabled: true, toastEnabled: false });
  });

  it('allows informational events to opt out of feed and toast', () => {
    expect(
      effectiveDelivery('informational', {
        feedEnabled: false,
        toastEnabled: false,
      }),
    ).toEqual({ feedEnabled: false, toastEnabled: false });
  });
});

describe('NotificationPolicyRegistry', () => {
  it('keeps repeated assignments and entitlement changes distinct while redelivery retains the same source identity', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    for (const type of ['workspace.work-item.assigned', 'procedure.assignment.created', 'platform.entitlement.changed']) {
      const input = { ...event({ workItemId: 'task-a', projectId: 'project-a', instanceId: 'instance-a', stepInstanceId: 'step-a', moduleKey: 'workspace', assigneeUserId: 'user-a' }), type };
      const first = await registry.resolve(input, directory);
      const duplicate = await registry.resolve(input, directory);
      const next = await registry.resolve({ ...input, id: '10000000-0000-4000-8000-000000000099' }, directory);
      expect(duplicate?.template.sourceId).toBe(first?.template.sourceId);
      expect(next?.template.sourceId).not.toBe(first?.template.sourceId);
    }
  });
  it('báo người tạo hồ sơ mỗi lần được xử lý: pha, bước, trả lại, hoàn duyệt; không báo chính người thao tác', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolve = (payload: Record<string, unknown>) =>
      registry.resolve(
        {
          ...event({ instanceId: 'i1', instanceCode: 'PR-1', stepInstanceId: 's1', stepName: 'Kế toán kiểm tra', actorName: 'Nga', recipientUserIds: ['creator', 'actor'], actorUserId: 'actor', ...payload }),
          type: 'procedure.step.processed',
        },
        directory,
      );
    const stage = await resolve({ kind: 'stage', waiting: 'duyệt' });
    expect(stage?.template.title).toBe('Hồ sơ đã được xử lý');
    expect(stage?.template.body).toBe('PR-1: Nga đã xử lý “Kế toán kiểm tra”, chờ duyệt.');
    expect(stage?.recipients).toEqual(['creator']);
    expect((await resolve({ kind: 'step', currentStepName: 'Lãnh đạo duyệt' }))?.template.body).toBe(
      'PR-1: Nga đã xong “Kế toán kiểm tra”, chuyển sang “Lãnh đạo duyệt”.',
    );
    expect((await resolve({ kind: 'return', currentStepName: 'Tạo đơn' }))?.template.title).toBe('Hồ sơ bị trả lại');
    expect((await resolve({ kind: 'withdraw' }))?.template.body).toBe(
      'PR-1: Nga đã hoàn duyệt, quay lại “Kế toán kiểm tra”.',
    );
  });
  it('hồ sơ bị trả lại, bị từ chối: nêu người, bước và lý do', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolve = async (type: string, payload: Record<string, unknown>, id = event({}).id) => {
      const base = { instanceId: 'i1', title: 'Mua máy đo Sông Xanh', actorName: 'Bình', ...payload };
      const resolved = await registry.resolve({ ...event(base), type, id }, directory);
      return resolved?.template;
    };
    const returned = { kind: 'return', caseTitle: 'Mua máy đo Sông Xanh', currentStepName: 'Lập đề nghị', assigneeUserIds: ['u1'], recipientUserIds: ['u1'] };
    const text = 'Mua máy đo Sông Xanh: Bình đã trả hồ sơ về “Lập đề nghị”.';
    for (const type of ['procedure.assignment.created', 'procedure.step.processed']) {
      expect(await resolve(type, { ...returned, notifyReason: 'Thiếu báo giá thứ ba' })).toMatchObject({
        title: 'Hồ sơ bị trả lại',
        body: `${text} Lý do: Thiếu báo giá thứ ba.`,
      });
      expect((await resolve(type, returned))?.body).toBe(text);
    }
    const rejected = { status: 'rejected', finalStepName: 'Giám đốc duyệt', requesterUserId: 'u1' };
    const first = await resolve('procedure.instance.completed', { ...rejected, notifyReason: 'Sai STK 0123456789012, sửa lại.' });
    expect(first?.body).toBe('Mua máy đo Sông Xanh: Bình đã từ chối ở bước “Giám đốc duyệt”. Lý do: Sai STK [số], sửa lại.');
    const again = await resolve('procedure.instance.completed', { ...rejected, status: 'completed' }, '10000000-0000-4000-8000-000000000099');
    expect(again?.body).toBe('Mua máy đo Sông Xanh.');
    expect(again?.sourceId).not.toBe(first?.sourceId);
  });
  it('nhắc hạn hồ sơ: nêu bước và giờ hết hạn; hạn mới của cùng bước là thông báo mới', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolve = async (type: string, payload: Record<string, unknown>) => {
      const base = { instanceId: 'i1', stepInstanceId: 's1', title: 'Mua máy đo', assigneeUserId: 'u1', ...payload };
      return (await registry.resolve({ ...event(base), type }, directory))?.template;
    };
    const step = { stepName: 'Giám đốc duyệt', dueAt: '2026-12-05T08:30:00.000Z' };
    const warning = await resolve('procedure.sla.warning', step);
    expect(warning?.body).toBe('Mua máy đo: bước “Giám đốc duyệt” hết hạn lúc 15:30 ngày 05/12.');
    expect((await resolve('procedure.sla.breached', step))?.body).toBe('Mua máy đo: bước “Giám đốc duyệt” đã hết hạn lúc 15:30 ngày 05/12.');
    const next = await resolve('procedure.sla.warning', { ...step, dueAt: '2026-12-08T08:30:00.000Z' });
    expect(next?.sourceId).not.toBe(warning?.sourceId);
    expect((await resolve('procedure.sla.warning', { dueAt: step.dueAt }))?.body).toBe('Mua máy đo');
  });
  it('công việc mỗi sáng: một tin gồm số việc đến hạn, số việc quá hạn và ba tên việc đầu', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolve = async (dueToday: number, overdue: number, titles: string[], day = '2026-12-07') =>
      (await registry.resolve({ ...event({ assigneeUserId: 'u1', day, dueToday, overdue, titles }), type: 'workspace.work-item.daily' }, directory))?.template;
    const full = await resolve(2, 1, ['Lắp tủ RMU', 'Nghiệm thu cáp', 'Gửi báo giá']);
    expect(full).toMatchObject({
      title: 'Công việc hôm nay',
      body: 'Hôm nay 2 việc đến hạn, 1 việc quá hạn: Lắp tủ RMU, Nghiệm thu cáp, Gửi báo giá.',
      deepLink: '/modules/workspace#my-work',
    });
    expect((await resolve(0, 1, ['Gửi báo giá']))?.body).toBe('1 việc quá hạn: Gửi báo giá.');
    expect((await resolve(2, 0, ['A', 'B']))?.body).toBe('Hôm nay 2 việc đến hạn: A, B.');
    expect((await resolve(3, 4, ['A', 'B', 'C']))?.body).toBe('Hôm nay 3 việc đến hạn, 4 việc quá hạn: A, B, C và 4 việc khác.');
    expect((await resolve(1, 0, ['A'], '2026-12-08'))?.sourceId).not.toBe(full?.sourceId);
  });
  it('dự án bán hàng tới giai đoạn của bạn: tiêu đề riêng, tới lượt lại là thông báo mới', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolve = async (cause: string, id = event({}).id) => {
      const payload = { opportunityId: 'o1', stageId: 's1', assigneeUserId: 'u1', recipientUserIds: ['u1'], cause };
      return (await registry.resolve({ ...event(payload), type: 'crm.opportunity.stage-assigned', id }, directory))?.template;
    };
    const first = await resolve('ACTIVATED');
    expect(first?.title).toBe('Đến lượt bạn ở dự án bán hàng');
    expect((await resolve('ACTIVATED', '10000000-0000-4000-8000-000000000099'))?.sourceId).not.toBe(first?.sourceId);
    expect((await resolve('OVERRIDE'))?.title).toBe('Giai đoạn dự án bán hàng thay đổi người đảm nhận');
  });
  it('báo người được giao đầu việc: một việc nêu tên việc, nhiều việc nêu số lượng; không báo chính người giao', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolve = (payload: Record<string, unknown>) =>
      registry.resolve(
        {
          ...event({
            instanceId: 'i1',
            instanceCode: 'PR-1',
            title: 'Sửa máy nén khí',
            stepInstanceId: 's1',
            stepName: 'Thực hiện sửa chữa',
            recipientUserIds: ['khoa', 'tho'],
            actorUserId: 'tho',
            ...payload,
          }),
          type: 'procedure.subtask.assigned',
        },
        directory,
      );
    const one = await resolve({ subtaskCount: 1, subtaskTitles: ['Tháo vỏ máy'] });
    expect(one?.recipients).toEqual(['khoa']);
    expect(one?.template.title).toBe('Bạn được giao đầu việc');
    expect(one?.template.body).toBe('Bạn được giao đầu việc “Tháo vỏ máy” của hồ sơ Sửa máy nén khí (bước Thực hiện sửa chữa).');
    expect(one?.template.deepLink).toBe('/modules/procedure#workspace/i1');
    expect(one?.policy).toMatchObject({ module: 'procedure', category: 'assignment', priority: 'actionable' });
    const many = await resolve({ subtaskCount: 5, subtaskTitles: ['A', 'B', 'C'] });
    expect(many?.template.title).toBe('Bạn được giao 5 đầu việc');
    expect(many?.template.body).toBe(
      'Bạn được giao 5 đầu việc của hồ sơ Sửa máy nén khí (bước Thực hiện sửa chữa): “A”, “B”, “C” và 2 việc khác.',
    );
    // Mỗi lần lưu là một thông báo riêng, lưu lại sau đó phát sự kiện mới thì báo tiếp.
    const next = await registry.resolve({ ...event({ instanceId: 'i1', recipientUserIds: ['khoa'], subtaskCount: 1, subtaskTitles: ['X'] }), type: 'procedure.subtask.assigned', id: '10000000-0000-4000-8000-000000000099' }, directory);
    expect(next?.template.sourceId).not.toBe(one?.template.sourceId);
  });
  it('báo người tạo hồ sơ khi hồ sơ được đổi dự án / công việc; không báo chính người đổi', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolved = await registry.resolve(
      {
        ...event({
          instanceId: 'i1',
          instanceCode: 'PR-1',
          projectCode: 'HN',
          projectName: 'Trạm Hà Nội',
          workItemCode: 'CV009',
          actorName: 'Nga',
          recipientUserIds: ['creator', 'actor'],
          actorUserId: 'actor',
        }),
        type: 'procedure.instance.relinked',
      },
      directory,
    );
    expect(resolved?.template.title).toBe('Hồ sơ được đổi dự án');
    expect(resolved?.template.body).toBe('PR-1: Nga đã chuyển sang dự án Trạm Hà Nội, công việc CV009.');
    expect(resolved?.template.deepLink).toBe('/modules/procedure#workspace/i1');
    expect(resolved?.recipients).toEqual(['creator']);
  });
  it('keeps recurring reminders for the same event distinct by occurrence', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const make = (startAt: string) => registry.resolve({ ...event({ eventId: 'event-a', participantUserIds: ['user-a'], startAt }), type: 'workspace.calendar-event.reminder' }, directory);
    const first = await make('2026-10-02T02:00:00Z');
    const second = await make('2026-10-03T02:00:00Z');
    expect(first?.template.sourceId).not.toBe(second?.template.sourceId);
  });
  it('excludes the actor and carries a 15-minute aggregation key', async () => {
    const registry = new NotificationPolicyRegistry([policy]);
    const resolved = await registry.resolve(
      event({
        workItemId: '42',
        projectId: 'project-1',
        title: 'Chuẩn bị báo cáo',
        assigneeUserId: 'user-2',
        actorUserId: 'user-2',
      }),
      directory,
    );

    expect(resolved).toEqual(
      expect.objectContaining({
        recipients: [],
        aggregationKey: 'workspace:assignment:project-1',
        aggregationWindowMinutes: 15,
      }),
    );
  });

  it('notifies the people mentioned in a procedure comment, never the author, and opens the instance', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const resolved = await registry.resolve(
      {
        ...event({
          mentionId: 'comment-1',
          threadId: 'instance-1',
          instanceId: 'instance-1',
          mentionedUserIds: ['user-b', 'user-c', 'user-author'],
          actorUserId: 'user-author',
          excerpt: 'Đậu Bá Kiên · QT-001: Nhờ @Tài Búa xem giúp',
          deepLink: '/procedures/instances/instance-1',
          sourceType: 'procedure_comment',
        }),
        type: 'procedure.mention.created',
        source: 'procedure-engine',
      },
      directory,
    );

    expect(resolved).toEqual(
      expect.objectContaining({
        policy: expect.objectContaining({ module: 'procedure', category: 'mention' }),
        recipients: ['user-b', 'user-c'],
        aggregationKey: 'procedure:mention:instance-1',
        aggregationWindowMinutes: 15,
        template: expect.objectContaining({
          title: 'Bạn được nhắc đến trong hồ sơ quy trình',
          body: 'Đậu Bá Kiên · QT-001: Nhờ @Tài Búa xem giúp',
          // Bộ giải đường dẫn đổi dạng ngắn thành đường mở đúng hồ sơ trong module Quy trình.
          deepLink: '/modules/procedure#workspace/instance-1',
          sourceType: 'procedure_comment',
          sourceId: 'comment-1',
        }),
      }),
    );
  });

  describe('Kho: gửi theo cài đặt người nhận, không gửi cho người có quyền ghi', () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const directory = (holders: Record<string, string[]> = {}): RecipientDirectory & { usersWithPermission: jest.Mock } => ({
      usersWithPermission: jest.fn(async () => ['writer-1', 'writer-2']),
      activeUsers: jest.fn(async (ids) => ids),
      usersForProcedureAssignments: jest.fn(async (assignments) =>
        assignments.flatMap((assignment) => holders[assignment.subjectId] ?? []),
      ),
    });
    const inventoryEvent = (type: string, payload: Record<string, unknown>): IntegrationEventEnvelope => ({
      ...event({}),
      type,
      payload,
    });

    it('yêu cầu xuất mới: gộp nhân viên được chọn và người giữ chức danh được chọn', async () => {
      const dir = directory({ 'position-thu-kho': ['holder-1', 'user-2'] });
      const resolved = await registry.resolve(
        inventoryEvent('inventory.issue-request.created', {
          documentId: 'doc-1',
          documentCode: 'PXK-001',
          summary: 'Có yêu cầu xuất mới PXK-001.',
          deepLink: '/modules/inventory#stock/movements/doc-1',
          recipientUserIds: ['user-2', 'user-3'],
          assignments: [{ subjectType: 'position', subjectId: 'position-thu-kho', role: 'S' }],
        }),
        dir,
      );
      expect([...(resolved?.recipients ?? [])].sort()).toEqual(['holder-1', 'user-2', 'user-3']);
      expect(dir.usersWithPermission).not.toHaveBeenCalled();
      expect(resolved?.template).toEqual(
        expect.objectContaining({
          title: 'Có yêu cầu xuất kho mới từ đơn bán',
          body: 'Có yêu cầu xuất mới PXK-001.',
          deepLink: '/modules/inventory#stock/movements/doc-1',
        }),
      );
    });

    it.each([
      'inventory.issue-request.created',
      'inventory.document.pending-approval',
      'inventory.return-request.created',
      'inventory.stocktake.pending',
      'inventory.stock.low',
      'inventory.reservation.expiring',
    ])('%s: chưa cấu hình người nhận thì không gửi cho ai (không rơi về quyền ghi)', async (type) => {
      const dir = directory();
      const resolved = await registry.resolve(
        inventoryEvent(type, { documentId: 'doc-1', sessionId: 's-1', materialId: 'm-1', sourceId: 'x-1', recipientUserIds: [], assignments: [] }),
        dir,
      );
      expect(resolved?.recipients).toEqual([]);
      expect(dir.usersWithPermission).not.toHaveBeenCalled();
    });

    it('người lập/gửi duyệt không tự nhận thông báo của chính mình', async () => {
      const resolved = await registry.resolve(
        inventoryEvent('inventory.document.pending-approval', {
          documentId: 'doc-2',
          actorUserId: 'user-1',
          recipientUserIds: ['user-1', 'user-2'],
          assignments: [],
        }),
        directory(),
      );
      expect(resolved?.recipients).toEqual(['user-2']);
    });

    it('CRM phát return-pending-warehouse với người nhận rỗng không còn policy (Kho tự phát return-request.created)', async () => {
      expect(registry.find('crm.delivery.return-pending-warehouse', 1)).toBeUndefined();
      expect(registry.find('inventory.return-request.created', 1)).toBeDefined();
      expect(registry.find('inventory.stocktake.variance', 1)).toBeUndefined();
    });
  });

  it('aggregates repeated low-stock alerts by material, not event source', async () => {
    const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
    const lowStockEvent: IntegrationEventEnvelope = {
      ...event({}),
      type: 'inventory.stock.low',
      payload: {
        sourceId: 'ledger-99',
        materialId: 'material-42',
        summary: 'Vật tư dưới ngưỡng.',
        recipientUserIds: ['user-1'],
      },
    };

    const resolved = await registry.resolve(lowStockEvent, {
      usersWithPermission: jest.fn(async () => ['user-1']),
      activeUsers: jest.fn(async (ids) => ids),
    });

    expect(resolved).toEqual(
      expect.objectContaining({
        aggregationKey: 'inventory:inventory.stock.low:material-42',
        template: expect.objectContaining({ sourceId: 'ledger-99' }),
      }),
    );
  });

  it('uses the permission directory and removes duplicate recipients', async () => {
    const usersWithPermission = jest.fn(async () => ['user-1', 'user-1', 'user-2']);
    const permissionDirectory: RecipientDirectory = {
      usersWithPermission,
      activeUsers: jest.fn(async (ids) => ids),
    };
    const registry = new NotificationPolicyRegistry([
      {
        ...policy,
        recipients: { kind: 'permission', permission: 'workspace.manage' },
      },
    ]);

    const resolved = await registry.resolve(
      event({ workItemId: '42', projectId: 'project-1', title: 'Báo cáo' }),
      permissionDirectory,
    );

    expect(usersWithPermission).toHaveBeenCalledWith('workspace.manage');
    expect(resolved?.recipients).toEqual(['user-1', 'user-2']);
  });
});
