import { PlatformBrandModule } from '@enterprise-platform/platform-brand';
import { PlatformCalendarModule } from '@enterprise-platform/platform-calendar';
import { PlatformReportModule } from '@enterprise-platform/platform-report';
import { PlatformChatModule } from '@enterprise-platform/platform-chat';
import { PlatformConnectModule } from '@enterprise-platform/platform-connect';
import { PlatformDataImportModule } from '@enterprise-platform/platform-data-import';
import { PlatformMailModule } from '@enterprise-platform/platform-mail';
import { PlatformIdentityModule } from '@enterprise-platform/platform-identity';
import { PlatformProfileModule } from '@enterprise-platform/platform-profile';
import { PlatformTenancyModule } from '@enterprise-platform/platform-tenancy';
import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({
  imports: [
    PlatformIdentityModule,
    PlatformBrandModule,
    PlatformDataImportModule,
    PlatformTenancyModule,
    // Chat nội bộ và ảnh đại diện: tính năng core, chạy cho mọi tenant không phụ thuộc phân hệ nào.
    PlatformProfileModule,
    PlatformChatModule,
    // Lịch biểu: tính năng core như chat, bảng core_schema.calendar_* (migration core 0020).
    PlatformCalendarModule,
    PlatformReportModule,
    // Mail: webmail nối hộp thư của nhà cung cấp mail hosting (IMAP/SMTP), bảng core_schema.mail_* (migration core 0057).
    PlatformMailModule,
    // ERP Connect: kênh chat với khách hàng (cổng khách, hộp thư khách, Zalo OA/OTP), bảng connect_schema.* (migration core 0061-0064).
    PlatformConnectModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
