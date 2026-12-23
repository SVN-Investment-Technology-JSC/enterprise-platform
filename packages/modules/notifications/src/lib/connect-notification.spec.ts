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

  it('tin khách nhắn KHÔNG tạo chuông (chỉ hiện ở số chưa đọc của chat; đẩy điện thoại/toast do hạ tầng chat phát), dù có người phụ trách hay Hộp thư chung', async () => {
    expect(await message({ staffRecipientIds: ['agent-1'] })).toBeUndefined();
    expect(await message({ recipientPermissions: ['connect.inbox.shared'] })).toBeUndefined();
    expect(await message({ conversationKind: 'group', conversationTitle: 'Nhóm A', staffRecipientIds: ['agent-1'] })).toBeUndefined();
    expect(DEFAULT_NOTIFICATION_POLICIES.some((policy) => policy.eventType === 'connect.message.sent')).toBe(false);
  });

  it('thẻ cuộc gọi nhỡ của khách cũng KHÔNG tạo chuông (như cuộc gọi nhỡ của chat nội bộ)', async () => {
    expect(await message({ messageKind: 'call', excerpt: 'Cuộc gọi thoại nhỡ', staffRecipientIds: ['agent-1'] })).toBeUndefined();
  });

  it('nhân viên nhắn cho khách KHÔNG tạo chuông cho ai', async () => {
    const reply = await message({ senderType: 'staff', senderId: 'agent-1', staffRecipientIds: ['agent-2'], recipientPermissions: ['connect.inbox.shared'] });
    expect([...(reply?.recipients ?? [])]).toEqual([]);
  });

  it('phân công VẪN có chuông cho đúng người được giao; khách mới vào VẪN có chuông cho người phụ trách hoặc người giữ quyền Hộp thư chung', async () => {
    const assigned = await registry.resolve(event('connect.conversation.assigned', { conversationId: 'conv-1', customerName: 'Anh Nam', assigneeUserId: 'agent-2', actorUserId: 'mgr', actorName: 'Quản lý', deepLink: '/connect/c' }), holders);
    expect([...(assigned?.recipients ?? [])]).toEqual(['agent-2']);
    expect(assigned?.template.title).toBe('Bạn được phân công một khách hàng');
    expect(assigned?.policy).toMatchObject({ module: 'chat', category: 'customer-chat' });
    const fresh = await registry.resolve(event('connect.customer.registered', { customerId: 'cus-9', displayName: 'Chị Lan', conversationId: 'conv-9', assigneeUserId: null, recipientPermissions: ['connect.inbox.shared'], deepLink: '/connect/c' }), holders);
    expect([...(fresh?.recipients ?? [])].sort()).toEqual(['agent-1', 'agent-2']);
    expect(fresh?.template).toMatchObject({ title: 'Khách mới vào kênh chat', sourceType: 'connect_customer', sourceId: 'conv-9' });
    expect(fresh?.policy).toMatchObject({ module: 'chat', category: 'customer-chat' });
    const owned = await registry.resolve(event('connect.customer.registered', { customerId: 'cus-9', displayName: 'Chị Lan', conversationId: 'conv-9', assigneeUserId: 'agent-1', recipientPermissions: [], deepLink: '/connect/c' }), holders);
    expect([...(owned?.recipients ?? [])]).toEqual(['agent-1']);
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

  it('connect.staff.notice (phần W3: khách tạo nhóm, đồng nghiệp chờ duyệt, báo cáo spam, nhắc sự kiện): chuông cho người nhận tính sẵn, không ai thì người giữ quyền; nội dung dựng sẵn', async () => {
    const notice = (payload: Record<string, unknown>) =>
      registry.resolve(event('connect.staff.notice', {
        conversationId: 'g-1', kind: 'group_created', title: 'Khách tạo nhóm có bạn', body: 'Nguyễn Hùng đã tạo nhóm "Dự án kho" và thêm bạn.', actorName: 'Nguyễn Hùng', actorUserId: null,
        recipientUserIds: ['agent-1'], recipientPermissions: [], deepLink: '/connect/g-1', sourceKey: 'group:g-1', ...payload,
      }), directory({ usersWithPermission: async (permission: string) => (permission === 'connect.group.manage' ? ['mgr-1'] : []) }));
    const created = await notice({});
    expect([...(created?.recipients ?? [])]).toEqual(['agent-1']);
    expect(created?.template).toMatchObject({ title: 'Khách tạo nhóm có bạn', deepLink: '/customers?conversation=g-1', sourceType: 'connect_staff_notice', sourceId: 'group_created:group:g-1' });
    const report = await notice({ kind: 'member_report', recipientUserIds: [], recipientPermissions: ['connect.group.manage'], sourceKey: 'report:r1' });
    expect([...(report?.recipients ?? [])]).toEqual(['mgr-1']);
    const byStaff = await notice({ kind: 'event_created', actorUserId: 'agent-1', recipientUserIds: ['agent-1', 'agent-2'] });
    expect([...(byStaff?.recipients ?? [])]).toEqual(['agent-2']);
  });
});
