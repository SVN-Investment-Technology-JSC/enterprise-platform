import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { NotificationPreference } from '@enterprise-platform/contracts-realtime';
import { NotificationPolicyRegistry, type NotificationPolicy } from '@enterprise-platform/module-notifications';
import { NotificationProcessor, type NotificationTenantRuntime } from './notification-processor.js';

const USER = '10000000-0000-4000-8000-000000000003';

function policyOf(priority: NotificationPolicy['priority'], category: string, eventType: string): NotificationPolicy {
  return {
    eventType,
    version: 1,
    module: 'workspace',
    category,
    priority,
    recipients: { kind: 'payload', fields: ['assigneeUserId'] },
    actorField: 'actorUserId',
    template: ({ payload }) => ({
      title: 'Thông báo',
      body: String(payload.title),
      deepLink: `/workspace/work-items/${String(payload.workItemId)}`,
      sourceType: 'workspace_work_item',
      sourceId: String(payload.workItemId),
    }),
  };
}

function eventOf(type: string): IntegrationEventEnvelope {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    type,
    version: 1,
    occurredAt: '2026-10-01T08:00:00.000Z',
    tenantId: '10000000-0000-4000-8000-000000000002',
    source: 'workspace',
    correlationId: 'c',
    payload: { workItemId: '42', title: 'T', assigneeUserId: USER, actorUserId: '10000000-0000-4000-8000-000000000004' },
  };
}

function runtime(preferences: readonly NotificationPreference[]): NotificationTenantRuntime {
  return {
    directory: { usersWithPermission: jest.fn(async () => []), activeUsers: jest.fn(async (ids) => ids) },
    store: {
      preferences: jest.fn(async () => preferences),
      process: jest.fn(async () => ({ status: 'duplicate' as const })),
      withdrawByMessage: jest.fn(async () => ({ withdrawn: 0, redacted: 0, users: 0 })),
      resolveByEntity: jest.fn(async () => ({ removed: 0, users: 0 })),
    },
    relay: { flush: jest.fn(async () => 0) },
  };
}

const MODULE_OFF: NotificationPreference = {
  module: 'workspace',
  category: '*',
  priority: 'informational',
  feedEnabled: false,
  toastEnabled: false,
};

async function deliveryFor(priority: NotificationPolicy['priority'], preferences: readonly NotificationPreference[], category = 'any') {
  const policy = policyOf(priority, category, `workspace.test.${priority}`);
  const tenant = runtime(preferences);
  await new NotificationProcessor({ resolve: jest.fn(async () => tenant) }, new NotificationPolicyRegistry([policy])).handle(eventOf(policy.eventType));
  return jest.mocked(tenant.store.process).mock.calls[0]?.[1];
}

describe('NotificationProcessor: tắt cả phân hệ', () => {
  it('thông báo thông tin của phân hệ bị tắt: không vào trung tâm, không popup', async () => {
    expect(await deliveryFor('informational', [MODULE_OFF])).toMatchObject({ feedEnabled: false, toastEnabled: false });
  });

  it('thông báo cần xử lý của phân hệ bị tắt: vẫn vào trung tâm, chỉ tắt popup', async () => {
    expect(await deliveryFor('actionable', [MODULE_OFF])).toMatchObject({ feedEnabled: true, toastEnabled: false });
  });

  it('thông báo bắt buộc luôn hiện dù tắt phân hệ', async () => {
    expect(await deliveryFor('required', [MODULE_OFF])).toMatchObject({ feedEnabled: true, toastEnabled: true });
  });

  it('dòng riêng của loại thắng dòng cả phân hệ (bật lại một loại trong phân hệ đang tắt)', async () => {
    const on: NotificationPreference = { module: 'workspace', category: 'chi-tiet', priority: 'informational', feedEnabled: true, toastEnabled: true };
    expect(await deliveryFor('informational', [MODULE_OFF, on], 'chi-tiet')).toMatchObject({ feedEnabled: true, toastEnabled: true });
    expect(await deliveryFor('informational', [MODULE_OFF, on], 'khac')).toMatchObject({ feedEnabled: false });
  });

  it('phân hệ khác không bị ảnh hưởng', async () => {
    const other: NotificationPreference = { ...MODULE_OFF, module: 'hrm' };
    expect(await deliveryFor('informational', [other])).toMatchObject({ feedEnabled: true, toastEnabled: true });
  });
});
