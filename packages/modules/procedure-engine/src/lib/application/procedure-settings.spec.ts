import {
  PROCEDURE_SETTINGS_DEFAULTS,
  isProcedureSettingsKey,
  normalizeApprovalExceptionCatalog,
  normalizeProcedureSetting,
} from './procedure-settings.js';

const valid = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Ngoại lệ ${id}`,
  role: 'R',
  subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
  isActive: true,
  sortOrder: 1,
  ...extra,
});

describe('approval.exceptions', () => {
  it('là khoá hợp lệ, mặc định là danh sách rỗng', () => {
    expect(isProcedureSettingsKey('approval.exceptions')).toBe(true);
    expect(isProcedureSettingsKey('approval.foo')).toBe(false);
    expect(PROCEDURE_SETTINGS_DEFAULTS['approval.exceptions']).toEqual({ items: [] });
    expect(normalizeProcedureSetting('approval.exceptions', undefined)).toEqual({ items: [] });
    expect(normalizeProcedureSetting('approval.exceptions', null)).toEqual({ items: [] });
  });

  it('giữ mục hợp lệ', () => {
    expect(normalizeApprovalExceptionCatalog({ items: [valid('e1', { description: ' Mô tả ' })] }).items).toEqual([
      {
        id: 'e1',
        name: 'Ngoại lệ e1',
        description: 'Mô tả',
        role: 'R',
        subject: { subjectType: 'position', subjectId: 'tgd', subjectLabel: 'Tổng Giám đốc' },
        isActive: true,
        sortOrder: 1,
      },
    ]);
  });

  it('bỏ mục thiếu vai, vai ngoài R/A/C, thiếu người hoặc loại người lạ', () => {
    const catalog = normalizeApprovalExceptionCatalog({
      items: [
        valid('ok'),
        valid('no-role', { role: undefined }),
        valid('role-e', { role: 'E' }),
        valid('role-s', { role: 'S' }),
        valid('no-subject', { subject: undefined }),
        valid('empty-subject', { subject: { subjectType: 'user', subjectId: '  ' } }),
        valid('unit', { subject: { subjectType: 'organization_unit', subjectId: 'u1' } }),
        valid('no-name', { name: '  ' }),
        { name: 'thiếu id', role: 'R' },
      ],
    });
    expect(catalog.items.map((item) => item.id)).toEqual(['ok']);
  });

  it('bỏ mục trùng id, giữ mục đứng trước', () => {
    const catalog = normalizeApprovalExceptionCatalog({
      items: [valid('e1', { name: 'Một' }), valid('e1', { name: 'Hai' })],
    });
    expect(catalog.items).toHaveLength(1);
    expect(catalog.items[0]?.name).toBe('Một');
  });

  it('giới hạn số lượng', () => {
    const items = Array.from({ length: 80 }, (_, index) => valid(`e${index}`, { sortOrder: index + 1 }));
    expect(normalizeApprovalExceptionCatalog({ items }).items).toHaveLength(50);
  });

  it('sắp theo sortOrder và thiếu nhãn người thì dùng id', () => {
    const catalog = normalizeApprovalExceptionCatalog({
      items: [
        valid('b', { sortOrder: 2 }),
        valid('a', { sortOrder: 1, subject: { subjectType: 'user', subjectId: 'u-1' } }),
      ],
    });
    expect(catalog.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(catalog.items[0]?.subject.subjectLabel).toBe('u-1');
  });

  it('isActive chỉ tắt khi ghi false rõ ràng', () => {
    expect(normalizeApprovalExceptionCatalog({ items: [valid('e1', { isActive: false })] }).items[0]?.isActive).toBe(false);
    expect(normalizeApprovalExceptionCatalog({ items: [valid('e1', { isActive: undefined })] }).items[0]?.isActive).toBe(true);
  });
});
