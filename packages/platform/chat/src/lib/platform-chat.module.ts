import { OfficePreviewConverter, S3ObjectStorage, tenantStorageOptions } from '@enterprise-platform/adapter-storage';
import { PlatformIdentityModule, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Module } from '@nestjs/common';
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
  controllers: [ChatController, ChatAliasController, ChatReminderController, MeetingController, PushController],
  providers: [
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
