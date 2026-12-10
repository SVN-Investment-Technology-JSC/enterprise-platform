import type { SocialSettings, UpdateSocialSettingsRequest } from '@enterprise-platform/contracts-social';
import { mayManageSettings } from '../domain/social-principal.js';
import { SocialForbiddenError, SocialValidationError } from '../domain/social.error.js';
import type { SocialSettingsPort } from './ports/social-settings.port.js';
import type { SocialActor } from './social-actor.js';

/**
 * Cài đặt phân hệ: mọi thành viên đọc được; `social.settings.manage` (hoặc `social.manage`, quản trị tenant) đổi cài đặt
 * duyệt bài; riêng "chỉ người được cấp quyền mới xem, đăng bài" chỉ quản trị tenant đổi.
 */
export class SocialSettingsService {
  constructor(private readonly settings: SocialSettingsPort) {}

  get(actor: SocialActor): Promise<SocialSettings> {
    return this.settings.get(actor.tenantId);
  }

  async update(actor: SocialActor, request: UpdateSocialSettingsRequest): Promise<SocialSettings> {
    if (!mayManageSettings(actor)) throw new SocialForbiddenError('Chỉ người quản lý Mạng nội bộ mới đổi được cài đặt.');
    if (typeof request !== 'object' || request === null || Array.isArray(request)) {
      throw new SocialValidationError('Cài đặt không hợp lệ.');
    }
    const patch: { wallRequireApproval?: boolean; enforceMemberPermissions?: boolean } = {};
    if (request.wallRequireApproval !== undefined) {
      if (typeof request.wallRequireApproval !== 'boolean') {
        throw new SocialValidationError('Cài đặt duyệt bài không hợp lệ.');
      }
      patch.wallRequireApproval = request.wallRequireApproval;
    }
    if (request.enforceMemberPermissions !== undefined) {
      if (typeof request.enforceMemberPermissions !== 'boolean') {
        throw new SocialValidationError('Cài đặt quyền xem và đăng bài không hợp lệ.');
      }
      // Bật cờ này khoá những ai chưa được cấp quyền khỏi Mạng nội bộ: chỉ quản trị tenant quyết định.
      if (!actor.isTenantAdmin) throw new SocialForbiddenError('Chỉ quản trị tenant mới đổi được quy tắc quyền xem và đăng bài.');
      patch.enforceMemberPermissions = request.enforceMemberPermissions;
    }
    if (Object.keys(patch).length === 0) return this.settings.get(actor.tenantId);
    return this.settings.update(actor.tenantId, patch, actor.userId);
  }
}
