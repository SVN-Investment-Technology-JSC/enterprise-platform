import { PlatformIdentityModule, PlatformIdentityService, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Module } from '@nestjs/common';
import { CalendarController } from './calendar.controller.js';
import { CalendarFleetRequestService } from './calendar-fleet-requests.service.js';
import { CalendarFleetService } from './calendar-fleet.service.js';
import { CalendarService } from './calendar.service.js';
import { HttpHrmCalendarFeedClient } from './hrm-calendar-feed.js';

/**
 * Lịch biểu của core (`/api/platform/v1/calendar`). Dữ liệu ở `core_schema.calendar_*` (migration core 0020), thông báo
 * qua outbox (`core.calendar-event.*`), nguồn nghỉ phép/công tác/sinh nhật/ngày lễ lấy từ HRM qua route nội bộ.
 */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [CalendarController],
  providers: [
    {
      provide: CalendarService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new CalendarService(access, new HttpHrmCalendarFeedClient()),
    },
    {
      provide: CalendarFleetService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new CalendarFleetService(access),
    },
    {
      provide: CalendarFleetRequestService,
      inject: [TenantCoreAccess, CalendarFleetService, PlatformIdentityService],
      // Cấp, gỡ quyền Duyệt xe, Điều chỉnh lịch đi qua đúng dịch vụ phân quyền của identity (audit, revision), không có đường cấp quyền riêng.
      useFactory: (access: TenantCoreAccess, fleet: CalendarFleetService, identity: PlatformIdentityService) =>
        new CalendarFleetRequestService(access, fleet, identity.authorization),
    },
  ],
  exports: [CalendarService, CalendarFleetService, CalendarFleetRequestService],
})
export class PlatformCalendarModule {}
