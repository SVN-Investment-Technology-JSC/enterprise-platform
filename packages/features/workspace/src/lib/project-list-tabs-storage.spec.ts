import { configFromTabs, defaultProjectTabConfig, resolveProjectTabs, toggleTab } from './project-list-tabs';
import {
  clearProjectTabConfig,
  projectTabsStorageKey,
  readProjectTabConfig,
  writeProjectTabConfig,
} from './project-list-tabs-storage';

beforeEach(() => window.localStorage.clear());
afterEach(() => jest.restoreAllMocks());

describe('lưu tab danh sách dự án theo người dùng', () => {
  it('chưa lưu gì thì không có cấu hình', () => {
    expect(readProjectTabConfig('u1')).toBeUndefined();
  });

  it('ghi rồi đọc lại đúng; mỗi người dùng một bản riêng', () => {
    const mine = configFromTabs(toggleTab(resolveProjectTabs(undefined), 'manage'));
    expect(writeProjectTabConfig('u1', mine)).toBe(true);
    expect(readProjectTabConfig('u1')).toEqual(mine);
    expect(readProjectTabConfig('u2')).toBeUndefined();
    expect(readProjectTabConfig(undefined)).toBeUndefined();
    expect(projectTabsStorageKey('u1')).not.toBe(projectTabsStorageKey('u2'));
  });

  it('xoá thì về mặc định', () => {
    writeProjectTabConfig('u1', defaultProjectTabConfig());
    clearProjectTabConfig('u1');
    expect(readProjectTabConfig('u1')).toBeUndefined();
  });

  it('dữ liệu hỏng thì bỏ qua, không ném lỗi', () => {
    window.localStorage.setItem(projectTabsStorageKey('u1'), '{không phải json');
    expect(readProjectTabConfig('u1')).toBeUndefined();
    window.localStorage.setItem(projectTabsStorageKey('u1'), JSON.stringify({ order: 3 }));
    expect(readProjectTabConfig('u1')).toBeUndefined();
  });

  it('localStorage bị chặn: đọc ra undefined, ghi trả false, không ném lỗi', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readProjectTabConfig('u1')).toBeUndefined();
    expect(writeProjectTabConfig('u1', defaultProjectTabConfig())).toBe(false);
    expect(() => clearProjectTabConfig('u1')).not.toThrow();
  });
});
