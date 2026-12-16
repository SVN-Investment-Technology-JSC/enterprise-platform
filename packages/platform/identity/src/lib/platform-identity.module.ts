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
import { GoogleDriveAppService } from './google-drive-app.service.js';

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
  ],
  providers: [PlatformIdentityService, TenantCoreAccess, {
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
    // Thư hệ thống qua SMTP, cấu hình bằng biến SMTP_* (docs/smtp.md); chưa cấu hình thì chỗ gửi thư báo lỗi rõ ràng.
    provide: SmtpMailer,
    useFactory: () => new SmtpMailer(),
  }],
  exports: [PlatformIdentityService, TenantCoreAccess, DesktopDevicesService, TenantLimitGate],
})
export class PlatformIdentityModule {}
