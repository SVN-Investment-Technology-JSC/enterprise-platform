import { describeScope, draftToSpec, EMPTY_SCOPE_DRAFT, sameScope, specToDraft } from './data-scope-draft';

describe('data-scope-draft', () => {
  it('không chọn gì thì theo quy tắc phân hệ, không phải toàn công ty', () => {
    expect(draftToSpec(EMPTY_SCOPE_DRAFT)).toEqual({ mode: 'module_default' });
    expect(specToDraft(null)).toEqual(EMPTY_SCOPE_DRAFT);
  });

  it('đổi qua lại giữa bản nháp và phạm vi, gộp trùng và sắp xếp', () => {
    const spec = draftToSpec({
      all: false,
      ownUnitTree: true,
      reports: false,
      unitIds: ['b', 'a', 'a'],
      reportsOfUserIds: ['u2', 'u1'],
    });
    expect(spec).toEqual({
      mode: 'sources',
      sources: [
        { kind: 'own_unit_tree' },
        { kind: 'units', unitIds: ['a', 'b'] },
        { kind: 'reports_of', userId: 'u1' },
        { kind: 'reports_of', userId: 'u2' },
      ],
    });
    expect(specToDraft(spec)).toEqual({
      all: false,
      ownUnitTree: true,
      reports: false,
      unitIds: ['a', 'b'],
      reportsOfUserIds: ['u1', 'u2'],
    });
  });

  it('toàn công ty thắng mọi lựa chọn khác', () => {
    expect(draftToSpec({ ...EMPTY_SCOPE_DRAFT, all: true, reports: true })).toEqual({ mode: 'all' });
  });

  it('so sánh phạm vi không phụ thuộc thứ tự', () => {
    expect(
      sameScope(
        { mode: 'sources', sources: [{ kind: 'units', unitIds: ['b', 'a'] }] },
        { mode: 'sources', sources: [{ kind: 'units', unitIds: ['a', 'b'] }] },
      ),
    ).toBe(true);
    expect(sameScope(undefined, { mode: 'module_default' })).toBe(true);
    expect(sameScope({ mode: 'all' }, undefined)).toBe(false);
  });

  it('mô tả bằng tên đơn vị và người', () => {
    const text = describeScope(
      { mode: 'sources', sources: [{ kind: 'own_unit_tree' }, { kind: 'units', unitIds: ['tn'] }] },
      (id) => (id === 'tn' ? 'VP Tây Nguyên' : id),
      (id) => id,
    );
    expect(text).toBe('Phạm vi: phòng ban của mình; VP Tây Nguyên');
  });
});

describe('phạm vi mặc định', () => {
  it('chọn sẵn phòng ban của mình và nhận ra phạm vi bỏ trống', async () => {
    const { DEFAULT_SCOPE, isEmptyScope } = await import('./data-scope-draft');
    expect(isEmptyScope(DEFAULT_SCOPE)).toBe(false);
    expect(isEmptyScope(undefined)).toBe(true);
    expect(isEmptyScope({ mode: 'module_default' })).toBe(true);
    expect(isEmptyScope({ mode: 'all' })).toBe(false);
  });
});
