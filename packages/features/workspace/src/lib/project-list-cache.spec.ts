import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import {
  PROJECT_LIST_CACHE_TTL_MS,
  clearProjectListCache,
  readProjectListCache,
  writeProjectListCache,
} from './project-list-cache';

const items = [{ id: 'p1', code: 'P-1', name: 'Một' }] as unknown as ProjectSummary[];
const STORAGE_KEY = 'workspace.projects-list.data';

beforeEach(() => {
  clearProjectListCache();
  window.sessionStorage.clear();
});

describe('bộ nhớ đệm danh sách dự án', () => {
  it('đọc lại đúng người dùng và đúng tab; người khác hay tab khác không thấy', () => {
    writeProjectListCache('u1', 'active', items, 3);
    expect(readProjectListCache('u1', 'active')).toMatchObject({ items, archivedTotal: 3 });
    expect(readProjectListCache('u2', 'active')).toBeUndefined();
    expect(readProjectListCache('u1', 'archived')).toBeUndefined();
    // Chưa biết người dùng là ai thì không đọc, không ghi.
    expect(readProjectListCache(undefined, 'active')).toBeUndefined();
    writeProjectListCache('', 'all', items);
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toContain('"userId":"u1"');
  });

  it('F5 (mất bộ nhớ của trang): đọc lại từ sessionStorage', () => {
    writeProjectListCache('u1', 'all', items, 0);
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    clearProjectListCache();
    window.sessionStorage.setItem(STORAGE_KEY, raw as string);
    expect(readProjectListCache('u1', 'all')?.items).toEqual(items);
  });

  it('hết hạn thì không hiện nữa', () => {
    const at = Date.now();
    writeProjectListCache('u1', 'active', items, undefined, { now: at });
    expect(readProjectListCache('u1', 'active', at + PROJECT_LIST_CACHE_TTL_MS - 1)).toBeDefined();
    expect(readProjectListCache('u1', 'active', at + PROJECT_LIST_CACHE_TTL_MS + 1)).toBeUndefined();
  });

  it('khác phiên bản hay dữ liệu hỏng: bỏ qua, không ném lỗi', () => {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 999, userId: 'u1', scope: 'active', items, at: Date.now() }));
    expect(readProjectListCache('u1', 'active')).toBeUndefined();
    window.sessionStorage.setItem(STORAGE_KEY, '{hỏng');
    expect(readProjectListCache('u1', 'active')).toBeUndefined();
  });

  it('persist: false chỉ cập nhật bộ nhớ của trang', () => {
    writeProjectListCache('u1', 'active', items, 1);
    const edited = [{ ...items[0], name: 'Đã sửa' }] as unknown as ProjectSummary[];
    writeProjectListCache('u1', 'active', edited, 1, { persist: false });
    expect(readProjectListCache('u1', 'active')?.items[0]?.name).toBe('Đã sửa');
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toContain('"Một"');
  });

  it('sessionStorage ném lỗi (chế độ riêng tư, đầy): vẫn chạy bằng bộ nhớ của trang', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    expect(() => writeProjectListCache('u1', 'active', items)).not.toThrow();
    expect(readProjectListCache('u1', 'active')?.items).toEqual(items);
    clearProjectListCache();
    expect(readProjectListCache('u1', 'active')).toBeUndefined();
    setItem.mockRestore();
    getItem.mockRestore();
  });
});
