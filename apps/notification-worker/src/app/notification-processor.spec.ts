import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type {
  NotificationPreference,
  NotificationRecord,
} from '@enterprise-platform/contracts-realtime';
import {
  NotificationPolicyRegistry,
  type NotificationPolicy,
} from '@enterprise-platform/module-notifications';
import { PermanentMessageError } from '@enterprise-platform/adapter-events';
import {
  NotificationProcessor,
  type NotificationTenantRuntime,
} from './notification-processor.js';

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
};

const event: IntegrationEventEnvelope = {
  id: '10000000-0000-4000-8000-000000000001',
  type: policy.eventType,
  version: 1,
  occurredAt: '2026-10-01T08:00:00.000Z',
  tenantId: '10000000-0000-4000-8000-000000000002',
  source: 'workspace',
  correlationId: 'work-item-42',
  payload: {
    workItemId: '42',
    title: 'Chuẩn bị báo cáo',
    assigneeUserId: '10000000-0000-4000-8000-000000000003',
    actorUserId: '10000000-0000-4000-8000-000000000004',
  },
};

function runtime(): NotificationTenantRuntime {
  const preferences: readonly NotificationPreference[] = [
    {
      module: 'workspace',
      category: 'assignment',
      priority: 'actionable',
      feedEnabled: true,
      toastEnabled: false,
    },
  ];
  const notification: NotificationRecord = {
    id: '10000000-0000-4000-8000-000000000005',
    module: 'workspace',
    category: 'assignment',
    priority: 'actionable',
    title: 'Bạn có công việc mới',
    body: 'Chuẩn bị báo cáo',
    deepLink: '/workspace/work-items/42',
    sourceType: 'workspace_work_item',
    sourceId: '42',
    aggregateCount: 1,
    createdAt: event.occurredAt,
    updatedAt: event.occurredAt,
    sequence: 1,
  };
  return {
    directory: {
      usersWithPermission: jest.fn(async () => []),
      activeUsers: jest.fn(async (ids) => ids),
    },
    store: {
      preferences: jest.fn(async () => preferences),
      process: jest.fn(async () => ({
        status: 'created' as const,
        notification,
        sequence: 1,
        toastEnabled: false,
      })),
      withdrawByMessage: jest.fn(async () => ({ withdrawn: 1, redacted: 0, users: 1 })),
      resolveByEntity: jest.fn(async () => ({ removed: 2, users: 2 })),
    },
    relay: { flush: jest.fn(async () => 1) },
  };
}

describe('NotificationProcessor', () => {
  it('processes active recipients with their effective preference then relays', async () => {
    const tenant = runtime();
    const processor = new NotificationProcessor(
      { resolve: jest.fn(async () => tenant) },
      new NotificationPolicyRegistry([policy]),
    );

    await expect(processor.handle(event)).resolves.toEqual({
      status: 'processed',
      recipients: 1,
      mutations: 1,
    });
    expect(tenant.store.process).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '10000000-0000-4000-8000-000000000003',
        sourceId: '42',
      }),
      expect.objectContaining({ feedEnabled: true, toastEnabled: false }),
    );
    expect(tenant.relay.flush).toHaveBeenCalledTimes(1);
  });

  it('acknowledges events for a tenant that is no longer active', async () => {
    const processor = new NotificationProcessor(
      { resolve: jest.fn(async () => undefined) },
      new NotificationPolicyRegistry([policy]),
    );

    await expect(processor.handle(event)).resolves.toEqual({
      status: 'tenant-inactive',
      recipients: 0,
      mutations: 0,
    });
  });

  it('flushes a pending delivery when the domain event is redelivered', async () => {
    const tenant = runtime();
    jest.mocked(tenant.store.process).mockResolvedValue({
      status: 'duplicate',
    });
    const processor = new NotificationProcessor(
      { resolve: jest.fn(async () => tenant) },
      new NotificationPolicyRegistry([policy]),
    );

    await expect(processor.handle(event)).resolves.toEqual({
      status: 'processed',
      recipients: 1,
      mutations: 0,
    });
    expect(tenant.relay.flush).toHaveBeenCalledTimes(1);
  });

  it('classifies an invalid envelope as a permanent message failure', async () => {
    const processor = new NotificationProcessor(
      { resolve: jest.fn(async () => runtime()) },
      new NotificationPolicyRegistry([policy]),
    );

    await expect(
      processor.handle({ ...event, occurredAt: 'invalid' }),
    ).rejects.toBeInstanceOf(PermanentMessageError);
  });

  describe('bài Mạng nội bộ bị xoá', () => {
    const changed = (change: string): IntegrationEventEnvelope => ({
      ...event,
      id: '10000000-0000-4000-8000-000000000010',
      type: 'social.post.changed',
      source: 'module-social',
      payload: { postId: '30000000-0000-4000-8000-000000000001', change, actorId: '10000000-0000-4000-8000-000000000004' },
    });

    it('xoá bài gỡ nội dung thông báo của bài đó', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([policy]));
      await expect(processor.handle(changed('deleted'))).resolves.toEqual({ status: 'processed', recipients: 1, mutations: 1 });
      expect(tenant.store.withdrawByMessage).toHaveBeenCalledWith(event.tenantId, {
        module: 'social',
        sourceType: 'social_post',
        messageId: '30000000-0000-4000-8000-000000000001',
        title: 'Bài viết đã bị gỡ',
        body: 'Bài viết này đã bị xoá khỏi Mạng nội bộ.',
      });
    });

    it('sửa hoặc ghim bài không phải thu hồi: bỏ qua, không coi là sự kiện hỏng', async () => {
      const tenant = runtime();
      const resolve = jest.fn(async () => tenant);
      const processor = new NotificationProcessor({ resolve }, new NotificationPolicyRegistry([policy]));
      for (const change of ['updated', 'pinned']) {
        await expect(processor.handle(changed(change))).resolves.toEqual({ status: 'ignored', recipients: 0, mutations: 0 });
      }
      expect(resolve).not.toHaveBeenCalled();
      expect(tenant.store.withdrawByMessage).not.toHaveBeenCalled();
    });
  });

  describe('tin chat bị thu hồi', () => {
    const recalled: IntegrationEventEnvelope = {
      ...event,
      id: '10000000-0000-4000-8000-000000000009',
      type: 'core.chat.message.recalled',
      source: 'platform-chat',
      payload: {
        messageId: '20000000-0000-4000-8000-000000000001',
        conversationId: '20000000-0000-4000-8000-000000000002',
        actorUserId: '10000000-0000-4000-8000-000000000004',
      },
    };

    it('gỡ nội dung thông báo nhắc tên của tin đó rồi đẩy outbox thông báo, không tạo thông báo mới', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor(
        { resolve: jest.fn(async () => tenant) },
        new NotificationPolicyRegistry([policy]),
      );

      await expect(processor.handle(recalled)).resolves.toEqual({ status: 'processed', recipients: 1, mutations: 1 });
      expect(tenant.store.withdrawByMessage).toHaveBeenCalledWith(recalled.tenantId, {
        module: 'chat',
        sourceType: 'core_chat_message',
        messageId: '20000000-0000-4000-8000-000000000001',
        title: 'Bạn được nhắc đến trong chat nội bộ',
        body: 'Có tin nhắn nhắc đến bạn.',
        remove: true,
      });
      expect(tenant.store.process).not.toHaveBeenCalled();
      expect(tenant.relay.flush).toHaveBeenCalledTimes(1);
    });

    it('vẫn đẩy outbox khi không còn gì để gỡ (lần giao lại), và bỏ qua tenant đã ngừng', async () => {
      const tenant = runtime();
      jest.mocked(tenant.store.withdrawByMessage).mockResolvedValue({ withdrawn: 0, redacted: 0, users: 0 });
      const processor = new NotificationProcessor(
        { resolve: jest.fn(async () => tenant) },
        new NotificationPolicyRegistry([policy]),
      );
      await expect(processor.handle(recalled)).resolves.toEqual({ status: 'processed', recipients: 0, mutations: 0 });
      expect(tenant.relay.flush).toHaveBeenCalledTimes(1);

      const inactive = new NotificationProcessor({ resolve: jest.fn(async () => undefined) }, new NotificationPolicyRegistry([policy]));
      await expect(inactive.handle(recalled)).resolves.toEqual({ status: 'tenant-inactive', recipients: 0, mutations: 0 });
    });

    it('id tin hỏng thì vào hàng chết, không đụng DB', async () => {
      const tenant = runtime();
      const resolve = jest.fn(async () => tenant);
      const processor = new NotificationProcessor({ resolve }, new NotificationPolicyRegistry([policy]));
      await expect(
        processor.handle({ ...recalled, payload: { ...(recalled.payload as Record<string, unknown>), messageId: 'không-phải-uuid' } }),
      ).rejects.toBeInstanceOf(PermanentMessageError);
      expect(resolve).not.toHaveBeenCalled();
    });

    it('lỗi DB khi gỡ thì ném ra để consumer thử lại', async () => {
      const tenant = runtime();
      jest.mocked(tenant.store.withdrawByMessage).mockRejectedValue(new Error('connection reset'));
      const processor = new NotificationProcessor(
        { resolve: jest.fn(async () => tenant) },
        new NotificationPolicyRegistry([policy]),
      );
      await expect(processor.handle(recalled)).rejects.toThrow('connection reset');
    });
  });
  describe('lịch biểu bị huỷ', () => {
    const calendarId = '40000000-0000-4000-8000-000000000001';
    const cancelled = (deepLink = `/calendar?event=${calendarId}`): IntegrationEventEnvelope => ({
      ...event,
      id: '10000000-0000-4000-8000-000000000020',
      type: 'core.calendar-event.cancelled',
      source: 'platform-calendar',
      payload: {
        eventId: calendarId,
        title: 'Họp giao ban',
        startAt: '2026-12-01T02:30:00.000Z',
        endAt: '2026-12-01T03:30:00.000Z',
        roomName: null,
        mode: 'ONLINE',
        actorUserId: '10000000-0000-4000-8000-000000000004',
        actorName: 'Nguyễn Văn An',
        recipientUserIds: ['10000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000004'],
        summary: 'Lịch đã bị huỷ',
        deepLink,
      },
    });
    const calendarPolicy: NotificationPolicy = {
      eventType: 'core.calendar-event.cancelled',
      version: 1,
      module: 'calendar',
      category: 'calendar',
      priority: 'informational',
      recipients: { kind: 'payload', fields: ['recipientUserIds'] },
      actorField: 'actorUserId',
      template: ({ payload }) => ({
        title: 'Lịch đã bị huỷ',
        body: String(payload.title),
        deepLink: String(payload.deepLink),
        sourceType: 'calendar_event_cancelled',
        sourceId: `${String(payload.eventId)}:cancelled`,
      }),
    };

    it('huỷ cả lịch: gỡ thông báo mời, nhắc cũ rồi vẫn tạo thông báo huỷ cho người tham gia (không báo người thao tác)', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([calendarPolicy]));

      await expect(processor.handle(cancelled())).resolves.toEqual({ status: 'processed', recipients: 1, mutations: 2 });
      expect(tenant.store.withdrawByMessage).toHaveBeenCalledWith(event.tenantId, {
        module: 'calendar',
        sourceType: 'calendar_event',
        messageId: calendarId,
        title: 'Lịch đã bị huỷ',
        body: 'Lịch này đã bị huỷ.',
      });
      expect(tenant.store.process).toHaveBeenCalledTimes(1);
      expect(tenant.store.process).toHaveBeenCalledWith(
        expect.objectContaining({ userId: '10000000-0000-4000-8000-000000000003', sourceType: 'calendar_event_cancelled' }),
        expect.anything(),
      );
      const order = [
        jest.mocked(tenant.store.withdrawByMessage).mock.invocationCallOrder[0],
        jest.mocked(tenant.store.process).mock.invocationCallOrder[0],
      ];
      expect(order[0]).toBeLessThan(order[1]);
    });

    it('huỷ một buổi của lịch lặp: không gỡ gì, chỉ báo huỷ', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([calendarPolicy]));
      await expect(
        processor.handle(cancelled(`/calendar?event=${calendarId}&at=2026-12-08T02%3A30%3A00.000Z`)),
      ).resolves.toEqual({ status: 'processed', recipients: 1, mutations: 1 });
      expect(tenant.store.withdrawByMessage).not.toHaveBeenCalled();
      expect(tenant.store.process).toHaveBeenCalledTimes(1);
    });

    it('giao lại: gỡ không đổi gì vẫn báo huỷ (chặn trùng nằm ở hộp thư đến của store)', async () => {
      const tenant = runtime();
      jest.mocked(tenant.store.withdrawByMessage).mockResolvedValue({ withdrawn: 0, redacted: 0, users: 0 });
      jest.mocked(tenant.store.process).mockResolvedValue({ status: 'duplicate' });
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([calendarPolicy]));
      await expect(processor.handle(cancelled())).resolves.toEqual({ status: 'processed', recipients: 1, mutations: 0 });
      expect(tenant.relay.flush).toHaveBeenCalled();
    });

    it('tenant ngừng hoạt động hoặc id lịch hỏng thì không tạo thông báo', async () => {
      const tenant = runtime();
      const inactive = new NotificationProcessor({ resolve: jest.fn(async () => undefined) }, new NotificationPolicyRegistry([calendarPolicy]));
      await expect(inactive.handle(cancelled())).resolves.toEqual({ status: 'tenant-inactive', recipients: 0, mutations: 0 });
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([calendarPolicy]));
      const broken = cancelled();
      await expect(
        processor.handle({ ...broken, payload: { ...(broken.payload as Record<string, unknown>), eventId: 'không-phải-uuid' } }),
      ).rejects.toBeInstanceOf(PermanentMessageError);
      expect(tenant.store.process).not.toHaveBeenCalled();
    });
  });
  describe('việc đã xong: đóng thông báo cần xử lý', () => {
    const approvedRequest = (status = 'APPROVED'): IntegrationEventEnvelope => ({
      ...event,
      id: '10000000-0000-4000-8000-000000000030',
      type: 'hrm.request.status-changed',
      source: 'hrm',
      payload: { requestId: '50000000-0000-4000-8000-000000000001', requestKind: 'LEAVE', status },
    });

    it('đơn đã duyệt: xoá thông báo cần duyệt của đơn (mọi người nhận) trước, theo mốc sự kiện, rồi sự kiện đi tiếp qua chính sách', async () => {
      const tenant = runtime();
      const resultPolicy: NotificationPolicy = {
        eventType: 'hrm.request.status-changed',
        version: 1,
        module: 'hrm',
        category: 'request-status',
        priority: 'actionable',
        recipients: { kind: 'payload', fields: ['requesterUserId'] },
        template: () => ({ title: 'Trạng thái yêu cầu đã thay đổi', body: 'Đơn của bạn đã được phê duyệt.', sourceType: 'hrm_request', sourceId: 'r:1' }),
      };
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([resultPolicy]));
      const approved = approvedRequest();
      await expect(
        processor.handle({ ...approved, payload: { ...(approved.payload as Record<string, unknown>), requesterUserId: '10000000-0000-4000-8000-000000000003' } }),
      ).resolves.toEqual({ status: 'processed', recipients: 1, mutations: 3 });
      expect(tenant.store.resolveByEntity).toHaveBeenCalledTimes(1);
      expect(tenant.store.resolveByEntity).toHaveBeenCalledWith(event.tenantId, {
        module: 'hrm',
        entity: 'hrm_request',
        entityId: '50000000-0000-4000-8000-000000000001',
        notAfter: event.occurredAt,
      });
      expect(tenant.store.process).toHaveBeenCalledTimes(1);
      expect(jest.mocked(tenant.store.resolveByEntity).mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(tenant.store.process).mock.invocationCallOrder[0],
      );
      expect(tenant.relay.flush).toHaveBeenCalled();
    });

    it('đơn chỉ đổi sang trạng thái chưa xong (chờ duyệt) thì không xoá gì', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([]));
      await expect(processor.handle(approvedRequest('PENDING'))).resolves.toEqual({ status: 'ignored', recipients: 0, mutations: 0 });
      expect(tenant.store.resolveByEntity).not.toHaveBeenCalled();
    });

    it('sự kiện sang lượt mới giữ thông báo của chính nó (keepCurrentEvent → exceptEventId)', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([]));
      const turn: IntegrationEventEnvelope = {
        ...event,
        id: '10000000-0000-4000-8000-000000000031',
        type: 'procedure.assignment.created',
        source: 'procedure-engine',
        payload: { instanceId: '60000000-0000-4000-8000-000000000001', stepInstanceId: 'step-2' },
      };
      await expect(processor.handle(turn)).resolves.toEqual({ status: 'processed', recipients: 0, mutations: 2 });
      expect(tenant.store.resolveByEntity).toHaveBeenCalledWith(event.tenantId, {
        module: 'procedure',
        entity: 'procedure_instance',
        entityId: '60000000-0000-4000-8000-000000000001',
        exceptEventId: turn.id,
        notAfter: event.occurredAt,
      });
    });

    it('hồ sơ kết thúc: chỉ xoá (không có chính sách trong sổ này), nhận lại sự kiện vẫn êm khi không còn gì để xoá', async () => {
      const tenant = runtime();
      jest.mocked(tenant.store.resolveByEntity).mockResolvedValue({ removed: 0, users: 0 });
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([]));
      const done: IntegrationEventEnvelope = {
        ...event,
        type: 'procedure.instance.completed',
        source: 'procedure-engine',
        payload: { instanceId: '60000000-0000-4000-8000-000000000001', status: 'completed' },
      };
      await expect(processor.handle(done)).resolves.toEqual({ status: 'ignored', recipients: 0, mutations: 0 });
      expect(tenant.store.resolveByEntity).toHaveBeenCalledTimes(1);
      expect(tenant.relay.flush).toHaveBeenCalled();
    });

    it('payload thiếu id bản ghi thì bỏ qua; lỗi DB thì ném ra để thử lại; tenant ngừng hoạt động thì báo tenant-inactive', async () => {
      const tenant = runtime();
      const processor = new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([]));
      const noId: IntegrationEventEnvelope = { ...event, type: 'workspace.work-item.completed', source: 'workspace', payload: {} };
      await expect(processor.handle(noId)).resolves.toEqual({ status: 'ignored', recipients: 0, mutations: 0 });
      expect(tenant.store.resolveByEntity).not.toHaveBeenCalled();

      jest.mocked(tenant.store.resolveByEntity).mockRejectedValue(new Error('connection reset'));
      await expect(processor.handle({ ...noId, payload: { workItemId: 'wi-1' } })).rejects.toThrow('connection reset');

      const inactive = new NotificationProcessor({ resolve: jest.fn(async () => undefined) }, new NotificationPolicyRegistry([]));
      await expect(inactive.handle({ ...noId, payload: { workItemId: 'wi-1' } })).resolves.toEqual({
        status: 'tenant-inactive',
        recipients: 0,
        mutations: 0,
      });
    });
  });
});
