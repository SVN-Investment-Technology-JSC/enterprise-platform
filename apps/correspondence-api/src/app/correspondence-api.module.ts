import { CORRESPONDENCE_ASSISTANT_READS } from '@enterprise-platform/contracts-correspondence';
import { CorrespondenceModule } from '@enterprise-platform/module-correspondence';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CorrespondenceAccessGuard } from './correspondence-access.guard';
import { HealthController } from './health.controller';

@Module({
  imports: [CorrespondenceModule],
  controllers: [
    HealthController,
    assistantActionsController('correspondence', {}, undefined, { reads: CORRESPONDENCE_ASSISTANT_READS }),
  ],
  providers: [{ provide: APP_GUARD, useClass: CorrespondenceAccessGuard }],
})
export class CorrespondenceApiModule {}
