import { OfficePreviewConverter, S3ObjectStorage, tenantStorageOptions } from '@enterprise-platform/adapter-storage';
import { PlatformIdentityModule, PlatformIdentityService, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Module } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_RELEASE_AUTHENTICATOR, AppReleaseController } from './app-release/app-release.controller.js';
import { AppReleaseSecrets } from './app-release/app-release-secrets.js';
import { AppReleaseService } from './app-release/app-release.service.js';
import { PgAppReleaseStore } from './app-release/app-release.store.js';
import { ChatAliasController } from './chat-alias.controller.js';
import { ChatAliasService } from './chat-alias.service.js';
import { ChatReminderController } from './chat-reminder.controller.js';
import { ChatReminderService } from './chat-reminder.service.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { MeetingController } from './meeting.controller.js';
import { MeetingService } from './meeting.service.js';
import { PushController } from './push.controller.js';

/**
 * Chat nội bộ của core (`/api/platform/v1/chat`). Dữ liệu ở `chat_schema` trong DB tenant (migration core 0015), tệp
 * đính kèm dưới `tenants/<id>/core/chat/` trong kho đối tượng chung, tín hiệu qua outbox tới realtime-api.
 */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [ChatController, ChatAliasController, ChatReminderController, MeetingController, PushController, AppReleaseController],
  providers: [
    // Phiên bản ứng dụng di động (docs/mobile-app-version.md): cấu hình ở DB platform (migration 0032), pool nhỏ riêng.
    { provide: APP_RELEASE_AUTHENTICATOR, useExisting: PlatformIdentityService },
    {
      provide: AppReleaseService,
      useFactory: () => {
        const pool = new Pool({
          connectionString: process.env.PLATFORM_DATABASE_URL ?? 'postgresql://platform:platform@localhost:55432/platform',
          max: 2,
          application_name: 'enterprise-platform:mobile-app-version',
        });
        pool.on('error', () => {
          // pg tự bỏ kết nối hỏng; không có listener thì lỗi 'error' làm sập tiến trình.
        });
        return new AppReleaseService(new PgAppReleaseStore(pool), { secrets: AppReleaseSecrets.fromEnv() });
      },
    },
    {
      provide: ChatAliasService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new ChatAliasService(access),
    },
    {
      provide: MeetingService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new MeetingService(access),
    },
    {
      provide: ChatReminderService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new ChatReminderService(access),
    },
    {
      provide: ChatService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => {
        const storage = new S3ObjectStorage(tenantStorageOptions());
        // Xem trước .doc/.xls/.ppt… bằng cách chuyển sang PDF (docs/office-preview.md); không đặt OFFICE_PREVIEW_URL thì tự tắt.
        return new ChatService(access, storage, undefined, undefined, OfficePreviewConverter.fromEnv(storage));
      },
    },
  ],
  exports: [ChatService],
})
export class PlatformChatModule {}
