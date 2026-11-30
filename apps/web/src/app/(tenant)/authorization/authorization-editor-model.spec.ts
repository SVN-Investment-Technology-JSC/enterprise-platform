import {
  adjacentId,
  canSaveDraft,
  changeSummary,
  draftChanges,
  emptyDraft,
  isDraftValid,
  type EditorDraft,
} from './authorization-editor-model';

const base: EditorDraft = {
  ...emptyDraft,
  id: 'p1',
  name: 'Kế toán kho',
  description: 'Xem kho',
  actionKeys: ['a', 'b'],
  permissionIds: ['x'],
};

describe('draftChanges', () => {
  it('giống bản gốc thì chưa có thay đổi', () => {
    const c = draftChanges('permissions', base, { ...base, actionKeys: ['b', 'a'] });
    expect(c).toEqual({ added: 0, removed: 0, infoChanged: false, dirty: false });
    expect(changeSummary(c)).toBe('Chưa có thay đổi');
  });

  it('đếm thêm và bớt hành động', () => {
    const c = draftChanges('permissions', base, { ...base, actionKeys: ['b', 'c', 'd'] });
    expect(c.added).toBe(2);
    expect(c.removed).toBe(1);
    expect(changeSummary(c)).toBe('Thay đổi: +2 / -1');
  });

  it('vai trò so theo permissionIds, không theo actionKeys', () => {
    const c = draftChanges('roles', base, { ...base, actionKeys: [], permissionIds: ['x', 'y'] });
    expect(c).toMatchObject({ added: 1, removed: 0, dirty: true });
  });

  it('chỉ đổi tên (bỏ qua khoảng trắng thừa) vẫn là thay đổi', () => {
    expect(draftChanges('permissions', base, { ...base, name: '  Kế toán kho ' }).dirty).toBe(false);
    const c = draftChanges('permissions', base, { ...base, name: 'Kế toán' });
    expect(c.dirty).toBe(true);
    expect(changeSummary(c)).toBe('Thay đổi: +0 / -0, có sửa thông tin định danh');
  });
});

describe('isDraftValid và canSaveDraft', () => {
  it('permission cần tên và ít nhất một hành động', () => {
    expect(isDraftValid('permissions', { ...emptyDraft, name: 'A' })).toBe(false);
    expect(isDraftValid('permissions', { ...emptyDraft, name: ' ', actionKeys: ['a'] })).toBe(false);
    expect(isDraftValid('permissions', { ...emptyDraft, name: 'A', actionKeys: ['a'] })).toBe(true);
  });

  it('vai trò chỉ cần tên', () => {
    expect(isDraftValid('roles', { ...emptyDraft, name: 'A' })).toBe(true);
  });

  it('sửa mà chưa đổi gì thì không lưu được, tạo mới hợp lệ thì lưu được', () => {
    const none = draftChanges('permissions', base, base);
    expect(canSaveDraft('permissions', false, none, base)).toBe(false);
    expect(canSaveDraft('permissions', true, none, base)).toBe(true);
    const edited = { ...base, actionKeys: [] };
    expect(canSaveDraft('permissions', false, draftChanges('permissions', base, edited), edited)).toBe(false);
  });
});

describe('adjacentId', () => {
  it('chọn mục sau, không có thì mục trước', () => {
    expect(adjacentId(['a', 'b', 'c'], 'b')).toBe('c');
    expect(adjacentId(['a', 'b', 'c'], 'c')).toBe('b');
    expect(adjacentId(['a'], 'a')).toBeUndefined();
    expect(adjacentId(['a'], 'zz')).toBeUndefined();
  });
});
