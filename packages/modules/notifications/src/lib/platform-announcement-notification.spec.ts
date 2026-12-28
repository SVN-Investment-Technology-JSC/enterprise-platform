import { PLATFORM_ANNOUNCEMENT_PUBLISHED, type IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { notificationDeepLink } from '@enterprise-platform/contracts-realtime';
import { DEFAULT_NOTIFICATION_POLICIES, SYSTEM_ANNOUNCEMENT_CATEGORY, notificationPreferenceCatalog } from './notification-catalog.js';
import { NotificationPolicyRegistry, type RecipientDirectory } from './notification-policy.js';

const registry = new NotificationPolicyRegistry(DEFAULT_NOTIFICATION_POLICIES);
const ANNOUNCEMENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function event(payload: Record<string, unknown>): IntegrationEventEnvelope {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    type: PLATFORM_ANNOUNCEMENT_PUBLISHED,
    version: 1,
    occurredAt: '2026-12-25T08:00:00.000Z',
    tenantId: '10000000-0000-4000-8000-000000000002',
    source: 'platform-core',
    correlationId: ANNOUNCEMENT,
    payload,
  };
}

const directory: RecipientDirectory = {
  usersWithPermission: jest.fn(async () => []),
  activeUsers: jest.fn(async (ids) => ids.filter((id) => id !== 'locked')),
  allActiveUsers: jest.fn(async () => ['u1', 'u2', 'locked']),
};

describe('thông báo hệ thống của Super admin (platform.announcement.published)', () => {
  it('báo mọi người dùng đang hoạt động của doanh nghiệp, mức bắt buộc, nội dung đầy đủ, mở Bảng điều khiển kèm hộp xem', async () => {
    const body = 'Hệ thống tạm dừng từ 22:00 đến 23:00 ngày 26/12.\nVui lòng lưu công việc trước giờ bảo trì.';
    const resolved = await registry.resolve(
      event({ announcementId: ANNOUNCEMENT, kind: 'maintenance', title: 'Bảo trì hệ thống', body, actorUserId: null }),
      directory,
    );
    expect(resolved?.policy).toMatchObject({ module: 'identity', category: SYSTEM_ANNOUNCEMENT_CATEGORY, priority: 'required' });
    expect([...(resolved?.recipients ?? [])]).toEqual(['u1', 'u2']);
    expect(resolved?.template).toMatchObject({
      title: 'Bảo trì hệ thống',
      body,
      deepLink: `/dashboard?announcement=${ANNOUNCEMENT}`,
      sourceType: 'platform_announcement',
      sourceId: ANNOUNCEMENT,
      data: { announcementId: ANNOUNCEMENT, kind: 'maintenance' },
    });
    // Liên kết đi qua danh sách đường cho phép (web, trợ lý máy tính và mobile dùng cùng quy tắc).
    expect(notificationDeepLink(resolved?.template.deepLink)).toBe(`/dashboard?announcement=${ANNOUNCEMENT}`);
  });

  it('có trong danh mục Tùy chọn thông báo ở mức bắt buộc (không tắt được)', () => {
    expect(notificationPreferenceCatalog()).toContainEqual({ module: 'identity', category: 'system', priority: 'required' });
  });
});
