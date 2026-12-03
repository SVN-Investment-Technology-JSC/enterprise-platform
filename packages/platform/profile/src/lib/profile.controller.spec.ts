import type { TenantCoreAccess } from '@enterprise-platform/platform-identity';
import type { Request } from 'express';
import { ProfileController } from './profile.controller.js';
import type { ProfileService } from './profile.service.js';
import type { ThemeService } from './theme.service.js';

// Chỉ cần lớp để Nest đọc kiểu tham số; bản thật kéo theo `jose` (ESM) mà Jest không nạp được.
jest.mock('@enterprise-platform/platform-identity', () => ({ TenantCoreAccess: class TenantCoreAccess {} }));

describe('ProfileController: lưu giao diện công ty', () => {
  const request = {} as Request;

  it('giải quyền từ DB (authorizedPrincipal) chứ không dùng quyền rỗng trong token, để người được cấp core.appearance.manage lưu được', async () => {
    const resolved = { tenantId: 't1', userId: 'u1', roles: ['tenant-user'], permissions: ['core.appearance.manage'] };
    const access = {
      principal: jest.fn().mockResolvedValue({ tenantId: 't1', userId: 'u1', roles: ['tenant-user'], permissions: [] }),
      authorizedPrincipal: jest.fn().mockResolvedValue(resolved),
      requireCsrf: jest.fn(),
    };
    const themes = { save: jest.fn().mockResolvedValue({ overrides: {} }) };
    const controller = new ProfileController(access as unknown as TenantCoreAccess, {} as ProfileService, themes as unknown as ThemeService);

    await controller.saveTheme(request, { overrides: {} });

    expect(access.authorizedPrincipal).toHaveBeenCalledWith(request);
    expect(access.principal).not.toHaveBeenCalled();
    expect(access.requireCsrf).toHaveBeenCalledWith(request);
    expect(themes.save).toHaveBeenCalledWith(resolved, { overrides: {} });
  });
});
