import { TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { isTenantAdmin, tenantActionHeld } from '@enterprise-platform/contracts-identity';
import { SOCIAL_SETTINGS, type SocialActor, type SocialSettingsPort } from '@enterprise-platform/module-social';
import { ModuleAccess } from '@enterprise-platform/platform-module-access';
import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';

/** Thời gian nhớ cài đặt `enforceMemberPermissions` của một tenant. */
const ENFORCEMENT_CACHE_MS = 15_000;

interface SocialRequest extends Request {
  socialActor?: SocialActor;
}

/**
 * JWT, CSRF, access-decision nằm ở `ModuleAccess` dùng chung; guard này chỉ
 * giữ phần riêng của Mạng nội bộ — ánh xạ quyền và dựng actor.
 *
 * Phân hệ mở cho mọi thành viên của tenant đã bật nó (như Trợ lý): vào bằng probe
 * `module.access`, mặc định ai cũng đọc và đăng bài được. Kiểm duyệt (`social.post.moderate`), quản lý
 * chuyên mục (`social.topic.manage`), cài đặt (`social.settings.manage`) luôn đòi quyền, hoặc vai trò quản
 * trị tenant (`social.manage` bao hàm hai quyền sau). Thao tác cụ thể (sửa bài của chính mình hay của
 * người khác) kiểm tiếp ở tầng application.
 *
 * Quản trị tenant có thể bật cài đặt `enforceMemberPermissions` (mặc định tắt): khi đó `social.read` và
 * `social.post.write` mới có tác dụng thật, người thiếu quyền không xem hay đăng được (tạo vai "chỉ xem").
 * Tắt thì giữ hành vi cũ: mọi thành viên đọc và đăng bài được.
 *
 * Phân hệ chưa có route nội bộ `/v1/internal/*` nào, nên không nhận lời gọi
 * service-to-service.
 */
@Injectable()
export class SocialAccessGuard implements CanActivate {
  private readonly access = new ModuleAccess({ moduleKey: 'social' });
  /** Cài đặt "bắt buộc quyền" theo tenant, nhớ ngắn để không đọc DB ở mọi request; đổi cài đặt có hiệu lực trong chốc lát. */
  private readonly enforcement = new Map<string, { readonly value: boolean; readonly until: number }>();

  constructor(
    private readonly databases: TenantDatabaseRegistry,
    @Inject(SOCIAL_SETTINGS) private readonly settings: SocialSettingsPort,
  ) {}

  private async enforcesMemberPermissions(tenantId: string): Promise<boolean> {
    const cached = this.enforcement.get(tenantId);
    if (cached && cached.until > Date.now()) return cached.value;
    let value = false;
    try {
      value = (await this.settings.get(tenantId)).enforceMemberPermissions === true;
    } catch {
      // Chưa đọc được cài đặt (phân hệ chưa khởi tạo xong): giữ hành vi mở như trước.
      value = false;
    }
    this.enforcement.set(tenantId, { value, until: Date.now() + ENFORCEMENT_CACHE_MS });
    return value;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<SocialRequest>();
    if (this.access.isHealthCheck(request)) return true;
    if (this.access.isInternal(request)) {
      throw new ForbiddenException({ code: 'ACCESS_DENIED', message: 'Không có route nội bộ.' });
    }

    this.access.requireCsrfForMutation(request);
    const principal = await this.access.tenantUser(request);
    const decision = await this.access.decision(principal, 'module.access');
    if (!decision.allowed || !decision.database || !decision.principal) {
      throw new ForbiddenException({
        code: decision.code ?? 'ACCESS_DENIED',
        message: 'Không được phép truy cập Mạng nội bộ.',
      });
    }

    // Đăng ký kết nối tenant trước: đọc cài đặt bên dưới cần nó.
    this.databases.register(decision.database);
    const held = decision.principal.permissions;
    const tenantAdmin = isTenantAdmin(decision.principal.roles);
    const canManage = tenantAdmin || tenantActionHeld(held, 'social.manage');
    const canModerate = tenantAdmin || tenantActionHeld(held, 'social.post.moderate');
    // Mặc định Mạng nội bộ mở cho mọi thành viên của tenant đã bật phân hệ: đọc và đăng bài không đòi quyền.
    // Quản trị tenant bật `enforceMemberPermissions` thì đòi đúng `social.read` / `social.post.write`.
    const enforced = !tenantAdmin && (await this.enforcesMemberPermissions(decision.principal.tenantId));
    const canWrite = !enforced || tenantActionHeld(held, 'social.post.write');
    const canRead = !enforced || tenantActionHeld(held, 'social.read');
    if (enforced && !canRead) {
      throw new ForbiddenException({
        code: 'SOCIAL_READ_DENIED',
        message: 'Bạn chưa được cấp quyền xem Mạng nội bộ. Liên hệ quản trị viên.',
      });
    }

    request.socialActor = {
      tenantId: decision.principal.tenantId,
      userId: decision.principal.userId,
      displayName: decision.principal.displayName,
      isTenantAdmin: tenantAdmin,
      canRead,
      canWrite,
      canModerate,
      canManage,
      canManageTopics: canManage || tenantActionHeld(held, 'social.topic.manage'),
      canManageSettings: canManage || tenantActionHeld(held, 'social.settings.manage'),
      canAdminGroups: tenantAdmin || tenantActionHeld(held, 'social.group.admin'),
      canReadDirectory: tenantAdmin || tenantActionHeld(held, 'social.directory.read'),
    };
    return true;
  }
}
