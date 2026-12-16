import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { DEFAULT_NOTIFICATION_POLICIES } from './notification-catalog.js';
import { NotificationPolicyRegistry, type RecipientDirectory } from './notification-policy.js';

const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);

function event(type: string, payload: Record<string, unknown>): IntegrationEventEnvelope {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    type,
    version: 1,
    occurredAt: '2026-10-05T08:00:00.000Z',
    tenantId: '10000000-0000-4000-8000-000000000002',
    source: 'test',
    correlationId: 'correlation-1',
    payload,
  };
}

function directory(overrides: Partial<RecipientDirectory> = {}): RecipientDirectory {
  return {
    usersWithPermission: jest.fn(async () => []),
    activeUsers: jest.fn(async (ids) => ids),
    ...overrides,
  };
}



describe('thông báo SVN Connect (kênh khách hàng)', () => {
  const holders = directory({ usersWithPermission: async (permission: string) => (permission === 'connect.inbox.shared' ? ['agent-1', 'agent-2'] : []) });
  const message = (payload: Record<string, unknown>) =>
    registry.resolve(
      event('connect.message.sent', {
        conversationId: 'conv-1', conversationKind: 'direct', conversationTitle: null, senderType: 'customer', senderId: 'cus-1', senderName: 'Anh Nam',
        excerpt: 'Báo giá giúp em', hasAttachments: false, staffRecipientIds: [], recipientPermissions: [], customerRecipientIds: [], deepLink: '/connect/conv-1', ...payload,
      }),
      holders,
    );

  it('khách nhắn khi đã có người phụ trách: chỉ người đó nhận; khi chưa phân công: chỉ người giữ quyền Hộp thư chung (không phải mọi người xem hộp thư)', async () => {
    const assigned = await message({ staffRecipientIds: ['agent-1'] });
    expect([...(assigned?.recipients ?? [])]).toEqual(['agent-1']);
    expect(assigned?.template).toMatchObject({ title: 'Anh Nam đã nhắn tin', body: 'Báo giá giúp em', sourceType: 'connect_conversation', sourceId: 'conv-1' });
    expect(assigned?.policy).toMatchObject({ module: 'chat', category: 'customer-chat' });
    const open = await message({ recipientPermissions: ['connect.inbox.shared'] });
    expect([...(open?.recipients ?? [])].sort()).toEqual(['agent-1', 'agent-2']);
  });

  it('nhân viên nhắn cho khách KHÔNG tạo chuông cho ai', async () => {
    const reply = await message({ senderType: 'staff', senderId: 'agent-1', staffRecipientIds: ['agent-2'], recipientPermissions: ['connect.inbox.shared'] });
    expect([...(reply?.recipients ?? [])]).toEqual([]);
  });

  it('phân công báo đúng người được giao; khách mới vào báo người phụ trách hoặc người giữ quyền xem', async () => {
    const assigned = await registry.resolve(event('connect.conversation.assigned', { conversationId: 'conv-1', customerName: 'Anh Nam', assigneeUserId: 'agent-2', actorUserId: 'mgr', actorName: 'Quản lý', deepLink: '/connect/c' }), holders);
    expect([...(assigned?.recipients ?? [])]).toEqual(['agent-2']);
    expect(assigned?.template.title).toBe('Bạn được phân công một khách hàng');
    const fresh = await registry.resolve(event('connect.customer.registered', { customerId: 'cus-9', displayName: 'Chị Lan', conversationId: 'conv-9', assigneeUserId: null, recipientPermissions: ['connect.inbox.shared'], deepLink: '/connect/c' }), holders);
    expect([...(fresh?.recipients ?? [])].sort()).toEqual(['agent-1', 'agent-2']);
  });

  it('được giao trao đổi / mời vào hội thoại / đồng nghiệp nhắn riêng: chỉ người nhận đích danh, bấm vào mở thẳng hội thoại', async () => {
    const granted = (payload: Record<string, unknown>) =>
      registry.resolve(event('connect.access.granted', { conversationId: 'conv-1', customerName: 'Chị Lan', actorUserId: 'boss', actorName: 'Sếp', note: null, deepLink: '/connect/conv-1', ...payload }), holders);
    const share = await granted({ kind: 'share', recipientUserIds: ['agent-2'], note: 'Hỏi báo giá' });
    expect([...(share?.recipients ?? [])]).toEqual(['agent-2']);
    expect(share?.template).toMatchObject({ title: 'Bạn được giao trao đổi với khách', deepLink: '/customers?conversation=conv-1', sourceType: 'connect_access' });
    expect(share?.template.body).toContain('Chị Lan');
    const dm = await granted({ kind: 'dm', recipientUserIds: ['agent-1'] });
    expect([...(dm?.recipients ?? [])]).toEqual(['agent-1']);
    expect(dm?.template.title).toBe('Đồng nghiệp đã nhắn riêng với khách của bạn');
    expect([...((await granted({ kind: 'invite', recipientUserIds: ['agent-2'], actorUserId: 'agent-2' }))?.recipients ?? [])]).toEqual([]);
  });
});
