import { MODULE_SECTIONS } from '@enterprise-platform/feature-module-shell';
import { HRM_HUBS } from './hrm-hub-tabs';
import { hrmNavigationSections } from './hrm-navigation';
import { hrmPagePermissions } from './hrm-permissions';

/**
 * Ô tìm nhanh của Portal liệt kê mục con HRM theo `MODULE_SECTIONS.hrm` (module-shell). Danh sách đó là bản sao của menu và các tab
 * trang gộp ở đây; thêm/đổi tên/đổi quyền một mục ở HRM mà quên sửa bản sao thì bản kiểm thử này báo đỏ.
 */
describe('Mục con HRM trong ô tìm nhanh khớp menu thật', () => {
  const registry = MODULE_SECTIONS['hrm'];
  const byPath = new Map(registry.map((section) => [section.path, section]));
  const pathOf = (href: string) => (href === '/' ? '/' : href);

  it('mọi mục menu bên trái có mặt, đúng nhãn và đúng quyền hiện mục', () => {
    for (const section of hrmNavigationSections) {
      for (const item of section.items) {
        const entry = byPath.get(pathOf(item.href ?? ''));
        expect({ page: item.href, found: Boolean(entry) }).toEqual({ page: item.href, found: true });
        expect(entry?.label).toBe(item.label);
        expect([...(entry?.anyOf ?? [])].sort()).toEqual([...(hrmPagePermissions[item.href ?? ''] ?? [])].sort());
      }
    }
  });

  it('mọi tab của trang gộp có mặt, đúng nhãn và đúng quyền; tab nhãn trùng trang cha vẫn khai theo ?view=', () => {
    for (const [page, tabs] of Object.entries(HRM_HUBS)) {
      for (const tab of tabs) {
        const entry = byPath.get(`${page}?view=${tab.id}`);
        expect({ tab: `${page}?view=${tab.id}`, found: Boolean(entry) }).toEqual({ tab: `${page}?view=${tab.id}`, found: true });
        expect([...(entry?.anyOf ?? [])].sort()).toEqual([...tab.permissions].sort());
      }
    }
  });

  it('không có mục thừa: mọi mục khai đều trỏ tới trang hoặc tab có thật', () => {
    const real = new Set<string>([
      ...hrmNavigationSections.flatMap((section) => section.items.map((item) => pathOf(item.href ?? ''))),
      ...Object.entries(HRM_HUBS).flatMap(([page, tabs]) => tabs.map((tab) => `${page}?view=${tab.id}`)),
    ]);
    expect(registry.filter((section) => !real.has(section.path)).map((section) => section.path)).toEqual([]);
  });
});
