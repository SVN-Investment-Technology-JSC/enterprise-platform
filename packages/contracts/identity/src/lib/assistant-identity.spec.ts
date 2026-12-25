import {
  ASSISTANT_DEFAULT_NAME,
  ASSISTANT_IDENTITY_ENDPOINT,
  assistantIdentityAdminEndpoint,
  buildAssistantIdentity,
  canManageAssistantIdentity,
  sanitizeAssistantName,
} from './assistant-identity.js';

describe('tên Trợ lý AI theo công ty', () => {
  it('mặc định ERP AI khi chưa đặt; rỗng / null là về mặc định', () => {
    expect(ASSISTANT_DEFAULT_NAME).toBe('ERP AI');
    expect(sanitizeAssistantName(null)).toEqual({ value: null, error: null });
    expect(sanitizeAssistantName('   ')).toEqual({ value: null, error: null });
    expect(buildAssistantIdentity(null, ASSISTANT_IDENTITY_ENDPOINT + '/avatar')).toEqual({
      name: 'ERP AI',
      customName: false,
      avatarUrl: null,
      avatarVersion: null,
      updatedAt: null,
    });
  });

  it('gộp khoảng trắng, tối đa 30 ký tự (đếm theo ký tự, kể cả tiếng Việt)', () => {
    expect(sanitizeAssistantName('  Trợ lý   Posotec ').value).toBe('Trợ lý Posotec');
    expect(sanitizeAssistantName('ệ'.repeat(30)).value).toBe('ệ'.repeat(30));
    expect(sanitizeAssistantName('a'.repeat(31)).error).toMatch(/30/);
  });

  it('từ chối ký tự điều khiển, dấu < > và kiểu khác chuỗi', () => {
    expect(sanitizeAssistantName('<b>AI</b>').error).not.toBeNull();
    expect(sanitizeAssistantName('AI\u0007').error).not.toBeNull();
    expect(sanitizeAssistantName(12).error).not.toBeNull();
  });

  it('có ảnh thì trả đường dẫn kèm phiên bản; tên đã lưu bị hỏng thì về mặc định', () => {
    const view = buildAssistantIdentity({ name: 'Savi', avatarVersion: 3, updatedAt: '2026-12-25T00:00:00.000Z' }, '/x/avatar');
    expect(view).toMatchObject({ name: 'Savi', customName: true, avatarUrl: '/x/avatar?v=3', avatarVersion: 3 });
    expect(buildAssistantIdentity({ name: '<x>', avatarVersion: null, updatedAt: null }, '/x').name).toBe('ERP AI');
  });

  it('đường dẫn quản trị nền tảng theo công ty', () => {
    expect(assistantIdentityAdminEndpoint('t-1')).toBe('/api/platform/v1/tenants/t-1/assistant-identity');
  });
});

describe('ai được đổi Trợ lý AI', () => {
  it('chỉ quản trị công ty (vai trò tenant-admin hoặc tenant.manage); quyền giao diện không đủ', () => {
    expect(canManageAssistantIdentity({ roles: ['tenant-admin'], permissions: [] })).toBe(true);
    expect(canManageAssistantIdentity({ roles: [], permissions: ['tenant.manage'] })).toBe(true);
    expect(canManageAssistantIdentity({ roles: ['member'], permissions: ['core.appearance.manage'] })).toBe(false);
    expect(canManageAssistantIdentity({})).toBe(false);
  });
});
