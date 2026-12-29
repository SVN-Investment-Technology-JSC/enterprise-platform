import { PROJECT_TAB_CONFIG_MAX_BYTES, parseProjectTabConfig, projectTabConfigBytes } from './project-tab-config.js';

describe('cấu hình tab Danh sách dự án (dùng chung web / server / mobile)', () => {
  it('đọc đúng dạng, bỏ phần lạ', () => {
    expect(parseProjectTabConfig({ order: ['a'], enabled: ['a'], known: ['a'], custom: [], rác: 1 })).toEqual({
      order: ['a'],
      enabled: ['a'],
      known: ['a'],
      custom: [],
    });
    expect(parseProjectTabConfig([])).toBeUndefined();
    expect(parseProjectTabConfig(undefined)).toBeUndefined();
  });

  it('giới hạn số id, độ dài id; bỏ id rỗng', () => {
    const many = Array.from({ length: 500 }, (_, index) => `t-${index}`);
    const parsed = parseProjectTabConfig({ order: [...many, '', 'x'.repeat(65)], enabled: many, custom: [{ id: 'x'.repeat(65), name: 'A', role: 'any', status: 'open' }] });
    expect(parsed?.order.length).toBeLessThanOrEqual(120);
    expect(parsed?.order).not.toContain('');
    expect(parsed?.custom).toEqual([]);
  });

  it('cỡ tính theo byte UTF-8 của JSON', () => {
    const config = { order: ['đ'], enabled: [], known: [], custom: [] };
    expect(projectTabConfigBytes(config)).toBe(JSON.stringify(config).length + 1);
    expect(PROJECT_TAB_CONFIG_MAX_BYTES).toBe(65536);
  });
});
