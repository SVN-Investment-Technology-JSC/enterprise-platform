import { Module } from '@nestjs/common';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { SmtpMailer } from '@enterprise-platform/adapter-mail';
import { TenantDeletionService } from '@enterprise-platform/platform-tenancy/deletion';
import { TenantDeletionController } from './tenant-deletion.controller.js';
import { PlatformAccessController } from './platform-access.controller.js';
import { PlatformIdentityController } from './platform-identity.controller.js';
import { PlatformMailController } from './platform-mail.controller.js';
import { PlatformIdentityService } from './platform-identity.service.js';
import { TenantLimitsController } from './tenant-limits.controller.js';
import { TenantLimitsService } from './tenant-limits.js';
import { TenantLimitGate } from './tenant-limit-gate.js';
import { TenantLimitsAdminController } from './tenant-limits-admin.controller.js';
import { TenantLimitsAdminService } from './tenant-limits-admin.js';
import { PlanModulesService } from './plan-modules.js';
import { PlatformLimitConfigService } from './tenant-limits-config.js';
import { TenantPlansAdminService } from './tenant-plans-admin.js';
import { TenantUsageService } from './tenant-usage.js';
import { UsageOverviewService } from './tenant-usage-overview.js';
import { TenantCoreAccess } from './tenant-core-access.js';
import { DesktopDevicesController } from './desktop-devices.controller.js';
import { DesktopDevicesService } from './desktop-devices.js';
import { TurnstileService } from './turnstile.service.js';
import { GoogleDriveAppController } from './google-drive-app.controller.js';
import { AmisAppController } from './amis-app.controller.js';
import { AmisAppService } from './amis-app.service.js';
import { GoogleDriveAppService } from './google-drive-app.service.js';
import { SystemMailSettingsService } from './system-mail-settings.js';
import { RecoveryEmailController } from './recovery-email.controller.js';
import { RecoveryEmailService } from './recovery-email.service.js';
import { PasswordForgotController } from './password-forgot.controller.js';
import { PasswordForgotService } from './password-forgot.service.js';
import { PlatformAnnouncementsController } from './platform-announcements.controller.js';
import { PlatformAnnouncementsService } from './platform-announcements.service.js';
import { AuditController } from './audit/audit.controller.js';
import { AuditService } from './audit/audit.service.js';

function platformPool(name: string, max: number) {
  return createPostgresPool(process.env.PLATFORM_DATABASE_URL ?? 'postgresql://platform:platform@localhost:55432/platform', {
    max,
    application_name: `enterprise-platform:${name}`,
  });
}

@Module({
  controllers: [
    PlatformIdentityController,
    PlatformAccessController,
    TenantDeletionController,
    TenantLimitsController,
    TenantLimitsAdminController,
    PlatformMailController,
    DesktopDevicesController,
    GoogleDriveAppController,
    AmisAppController,
    RecoveryEmailController,
    PasswordForgotController,
    PlatformAnnouncementsController,
    AuditController,
  ],
  providers: [PlatformIdentityService, TenantCoreAccess, {
    // Nhật ký hoạt động (docs/nhat-ky-hoat-dong.md): ghi vào DB tenant qua pool giữ lâu của TenantCoreAccess; nhật ký nền tảng ở DB platform.
    provide: AuditService,
    inject: [TenantCoreAccess],
    useFactory: (access: TenantCoreAccess) => new AuditService(platformPool('audit-api', 3), (tenantId) => access.pool(tenantId)),
  }, {
    // Cloudflare Turnstile ở form đăng nhập, cấu hình bằng biến TURNSTILE_* (docs/turnstile.md).
    provide: TurnstileService,
    useFactory: () => new TurnstileService(),
  }, {
    // Trợ lý máy tính: thiết bị đã liên kết (bảng riêng, không đụng phiên của web/mobile).
    provide: DesktopDevicesService,
    useFactory: () => new DesktopDevicesService(createPostgresPool(process.env.PLATFORM_DATABASE_URL ?? 'postgresql://platform:platform@localhost:55432/platform', {
      max: 3, application_name: 'enterprise-platform:desktop-devices-api',
    })),
  }, {
    provide: TenantDeletionService,
    useFactory: () => new TenantDeletionService(createPostgresPool(process.env.PLATFORM_DATABASE_URL ?? 'postgresql://platform:platform@localhost:55432/platform', {
      max: 4, application_name: 'enterprise-platform:tenant-deletion-api',
    })),
  }, {
    provide: TenantLimitsService,
    useFactory: () => new TenantLimitsService(createPostgresPool(process.env.PLATFORM_DATABASE_URL ?? 'postgresql://platform:platform@localhost:55432/platform', {
      max: 2, application_name: 'enterprise-platform:tenant-limits-api',
    })),
  }, {
    // Đếm mức dùng thật trong DB tenant (pool giữ lâu theo tenant của TenantCoreAccess), cache 5 giây.
    provide: TenantUsageService,
    inject: [TenantCoreAccess],
    useFactory: (access: TenantCoreAccess) => new TenantUsageService(access),
  }, {
    provide: TenantLimitGate,
    inject: [TenantLimitsService, TenantUsageService],
    useFactory: (limits: TenantLimitsService, usage: TenantUsageService) => new TenantLimitGate(limits, usage),
  }, {
    // Nối cổng hạn mức vào PlatformIdentityService (chặn tạo người dùng, mở lại tài khoản, nhập hàng loạt).
    provide: 'IDENTITY_LIMIT_GATE_WIRING',
    inject: [PlatformIdentityService, TenantLimitGate],
    useFactory: (identity: PlatformIdentityService, gate: TenantLimitGate) => {
      identity.useLimitGate(gate);
      return true;
    },
  }, {
    // Ứng dụng OAuth Google dùng chung cho Google Drive cá nhân (mã bí mật mã hoá bằng GOOGLE_DRIVE_SECRET_KEY).
    provide: GoogleDriveAppService,
    useFactory: () => new GoogleDriveAppService(platformPool('google-drive-app-api', 2)),
  }, {
    // Ứng dụng đối tác MISA dùng chung cho Kết nối AMIS Kế toán (Client ID mã hoá bằng AMIS_SECRET_KEY).
    provide: AmisAppService,
    useFactory: () => new AmisAppService(platformPool('amis-app-api', 2)),
  }, {
    provide: PlatformLimitConfigService,
    useFactory: () => new PlatformLimitConfigService(platformPool('tenant-limits-config-api', 2)),
  }, {
    // Phân hệ của gói; kích hoạt phân hệ cho tenant tái dùng đúng luồng cấp phân hệ của PlatformIdentityService.
    provide: PlanModulesService,
    inject: [PlatformIdentityService],
    useFactory: (identity: PlatformIdentityService) =>
      new PlanModulesService(platformPool('plan-modules-api', 2), {
        enableModule: async (tenantId, moduleKey, actorId) => {
          await identity.setEntitlement(tenantId, moduleKey, true, actorId);
        },
      }),
  }, {
    provide: TenantLimitsAdminService,
    inject: [TenantLimitsService, TenantUsageService, PlatformLimitConfigService, PlanModulesService],
    useFactory: (limits: TenantLimitsService, usage: TenantUsageService, config: PlatformLimitConfigService, modules: PlanModulesService) =>
      new TenantLimitsAdminService(platformPool('tenant-limits-admin-api', 3), limits, usage, config, modules),
  }, {
    provide: TenantPlansAdminService,
    inject: [TenantLimitsService, TenantUsageService, PlanModulesService],
    useFactory: (limits: TenantLimitsService, usage: TenantUsageService, modules: PlanModulesService) =>
      new TenantPlansAdminService(platformPool('tenant-plans-admin-api', 2), limits, usage, modules),
  }, {
    // Tổng hợp mức dùng mọi tenant: đếm 3 tenant cùng lúc, 5 giây mỗi tenant, cache 60 giây.
    provide: UsageOverviewService,
    inject: [TenantLimitsService, TenantUsageService],
    useFactory: (limits: TenantLimitsService, usage: TenantUsageService) =>
      new UsageOverviewService(platformPool('usage-overview-api', 2), limits, usage),
  }, {
    // Cấu hình thư hệ thống của Super admin (DB nền tảng; mật khẩu mã hoá bằng khoá con của MAIL_SECRET_KEY), không có thì biến SMTP_*.
    provide: SystemMailSettingsService,
    useFactory: () => new SystemMailSettingsService(platformPool('system-mail-api', 2)),
  }, {
    // Thư hệ thống qua SMTP (docs/smtp.md): đọc cấu hình động trước mỗi lần gửi nên Super admin lưu là có hiệu lực ngay.
    // Chưa cấu hình thì chỗ gửi thư báo "Hệ thống chưa cấu hình email".
    provide: SmtpMailer,
    inject: [SystemMailSettingsService],
    useFactory: (settings: SystemMailSettingsService) => new SmtpMailer(() => settings.resolveConfig()),
  }, {
    // Email cá nhân (email khôi phục) của nhân viên: DB tenant qua pool giữ lâu của TenantCoreAccess; nhật ký ở DB nền tảng.
    provide: RecoveryEmailService,
    inject: [TenantCoreAccess, SmtpMailer],
    useFactory: (access: TenantCoreAccess, mailer: SmtpMailer) =>
      new RecoveryEmailService({ databases: access, platform: platformPool('recovery-email-api', 2), mailer }),
  }, {
    // Quên mật khẩu công khai: gửi mã tới email cá nhân đã xác nhận, đúng mã thì gửi mật khẩu mới và thu hồi mọi phiên.
    provide: PasswordForgotService,
    inject: [TenantCoreAccess, SmtpMailer],
    useFactory: (access: TenantCoreAccess, mailer: SmtpMailer) =>
      new PasswordForgotService({ databases: access, platform: platformPool('password-forgot-api', 3), mailer }),
  }, {
    // Thông báo hệ thống của Super admin: lịch sử + outbox nền tảng (mỗi doanh nghiệp một sự kiện); đếm người nhận bằng TenantUsageService.
    provide: PlatformAnnouncementsService,
    inject: [TenantUsageService],
    useFactory: (usage: TenantUsageService) => new PlatformAnnouncementsService(platformPool('announcements-api', 2), usage),
  }],
  exports: [PlatformIdentityService, TenantCoreAccess, DesktopDevicesService, TenantLimitGate, AuditService],
})
export class PlatformIdentityModule {}
