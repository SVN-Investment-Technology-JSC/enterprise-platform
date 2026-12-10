import { TENANT_PERMISSION_ACTIONS, expandTenantActions, tenantActionHeld } from '@enterprise-platform/contracts-identity';

describe('quyền Mạng nội bộ, Văn thư, Tài liệu chung ở nhóm 5', () => {
  const keys = new Set(TENANT_PERMISSION_ACTIONS.map((action) => action.key as string));
  const labelOf = (key: string) => TENANT_PERMISSION_ACTIONS.find((action) => action.key === key)?.label ?? '';

  it('các action mới có trong danh mục duy nhất', () => {
    expect(keys.has('social.topic.manage')).toBe(true);
    expect(keys.has('social.settings.manage')).toBe(true);
  });

  it('social.manage vẫn gồm quản lý chuyên mục và cài đặt (người đang giữ không mất gì)', () => {
    for (const key of ['social.topic.manage', 'social.settings.manage', 'social.post.moderate', 'social.post.write', 'social.read']) {
      expect(tenantActionHeld(['social.manage'], key)).toBe(true);
    }
    expect(expandTenantActions(['social.manage'])).toEqual(
      expect.arrayContaining(['social.topic.manage', 'social.settings.manage', 'social.directory.read']),
    );
  });

  it('quyền con tách ra chỉ làm đúng việc của nó, kéo theo quyền xem', () => {
    expect(tenantActionHeld(['social.topic.manage'], 'social.read')).toBe(true);
    expect(tenantActionHeld(['social.topic.manage'], 'social.settings.manage')).toBe(false);
    expect(tenantActionHeld(['social.settings.manage'], 'social.topic.manage')).toBe(false);
    expect(tenantActionHeld(['social.settings.manage'], 'social.post.moderate')).toBe(false);
    expect(tenantActionHeld(['social.topic.manage'], 'social.manage')).toBe(false);
  });

  it('correspondence.config không kéo theo quản trị văn thư; manage kéo theo cấu hình', () => {
    expect(tenantActionHeld(['correspondence.config'], 'correspondence.manage')).toBe(false);
    expect(tenantActionHeld(['correspondence.manage'], 'correspondence.config')).toBe(true);
    expect(tenantActionHeld(['correspondence.delegation.manage'], 'correspondence.config')).toBe(false);
  });

  it('nhãn nói rõ phạm vi thật của các quyền gộp', () => {
    expect(labelOf('social.manage')).toContain('cài đặt');
    expect(labelOf('social.post.moderate')).toContain('sửa');
    expect(labelOf('shared.trash.purge')).toContain('Quản trị kho');
    expect(labelOf('shared.nas.delete')).toContain('NAS');
    expect(labelOf('correspondence.manage')).toContain('chưa gồm');
    expect(labelOf('correspondence.config')).toContain('Quản trị văn thư');
    expect(labelOf('correspondence.ledger.export')).toContain('1.000');
  });
});
