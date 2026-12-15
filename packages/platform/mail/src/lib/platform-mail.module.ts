import { PlatformIdentityModule, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Module, type OnModuleDestroy, Inject } from '@nestjs/common';
import { MailController } from './mail.controller.js';
import { MailExtrasService } from './mail-extras.service.js';
import { MailService } from './mail.service.js';

/**
 * Ứng dụng lõi Mail (`/api/platform/v1/mail`): webmail nối hộp thư của nhà cung cấp mail hosting qua IMAP/SMTP. ERP không lưu thư;
 * dữ liệu ở `core_schema.mail_*` (migration core 0057) chỉ gồm cấu hình máy chủ và tài khoản hộp thư (mật khẩu mã hoá).
 */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [MailController],
  providers: [
    {
      provide: MailService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new MailService(access),
    },
    {
      provide: MailExtrasService,
      inject: [TenantCoreAccess, MailService],
      useFactory: (access: TenantCoreAccess, mail: MailService) => new MailExtrasService(access, mail),
    },
  ],
  exports: [MailService, MailExtrasService],
})
export class PlatformMailModule implements OnModuleDestroy {
  constructor(@Inject(MailService) private readonly mail: MailService) {}

  async onModuleDestroy(): Promise<void> {
    await this.mail.imapSessions.closeAll();
  }
}
