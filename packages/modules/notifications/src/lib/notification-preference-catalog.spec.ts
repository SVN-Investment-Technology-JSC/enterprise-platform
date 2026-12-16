import { DEFAULT_NOTIFICATION_POLICIES, notificationPreferenceCatalog } from './notification-catalog.js';

describe('notificationPreferenceCatalog', () => {
  it('liệt kê mọi loại thông báo hệ thống phát, không trùng, sắp theo module rồi loại', () => {
    const items = notificationPreferenceCatalog();
    const keys = items.map((item) => `${item.module}:${item.category}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
    for (const policy of DEFAULT_NOTIFICATION_POLICIES) {
      expect(keys).toContain(`${policy.module}:${policy.category}`);
    }
    expect(items.some((item) => item.module === 'workspace')).toBe(true);
  });

  it('cùng loại có nhiều sự kiện thì lấy độ ưu tiên nghiêm ngặt nhất', () => {
    const base = DEFAULT_NOTIFICATION_POLICIES[0];
    const items = notificationPreferenceCatalog([
      { ...base, eventType: 'a', module: 'hrm', category: 'x', priority: 'informational' },
      { ...base, eventType: 'b', module: 'hrm', category: 'x', priority: 'actionable' },
      { ...base, eventType: 'c', module: 'hrm', category: 'y', priority: 'informational' },
    ], []);
    expect(items).toEqual([
      { module: 'hrm', category: 'x', priority: 'actionable' },
      { module: 'hrm', category: 'y', priority: 'informational' },
    ]);
  });

  it('có nhóm chỉ đẩy "Cập nhật ứng dụng" (app:update), mức thông tin nên người dùng tắt được', () => {
    const items = notificationPreferenceCatalog();
    expect(items).toContainEqual({ module: 'app', category: 'update', priority: 'informational' });
    expect(DEFAULT_NOTIFICATION_POLICIES.some((policy) => policy.module === 'app')).toBe(false);
  });
});
