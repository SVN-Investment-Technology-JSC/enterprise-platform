import { CALENDAR_PERMISSION_ACTIONS } from '@enterprise-platform/contracts-calendar';
import { TENANT_PERMISSION_ACTIONS, TENANT_ACTION_IMPLIES } from '@enterprise-platform/contracts-identity';

describe('quyền Lịch biểu trong danh mục quyền chung', () => {
  const catalog = new Set<string>(TENANT_PERMISSION_ACTIONS.map((a) => a.key));

  it('CALENDAR_PERMISSION_ACTIONS khớp đúng các action core.calendar.* của TENANT_PERMISSION_ACTIONS', () => {
    const inCatalog = [...catalog].filter((key) => key.startsWith('core.calendar.')).sort();
    expect([...CALENDAR_PERMISSION_ACTIONS].sort()).toEqual(inCatalog);
  });

  it('mọi quyền bao hàm của Lịch biểu đều có trong danh mục', () => {
    for (const [manager, implied] of Object.entries(TENANT_ACTION_IMPLIES)) {
      if (!manager.startsWith('core.calendar.')) continue;
      for (const key of implied) expect(catalog.has(key)).toBe(true);
    }
  });
});
