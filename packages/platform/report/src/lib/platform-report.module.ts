import { PlatformIdentityModule, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Module } from '@nestjs/common';
import { ReportController } from './report.controller.js';
import { ReportService } from './report.service.js';

/** Ứng dụng lõi Báo cáo (`/api/platform/v1/reports`); dữ liệu ở `core_schema.reports*` (migration core 0052). */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [ReportController],
  providers: [
    {
      provide: ReportService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new ReportService(access),
    },
  ],
})
export class PlatformReportModule {}
