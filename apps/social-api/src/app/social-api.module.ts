import { SOCIAL_ASSISTANT_READS } from '@enterprise-platform/contracts-social';
import { SocialModule } from '@enterprise-platform/module-social';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { SocialAccessGuard } from './social-access.guard';

@Module({
  imports: [SocialModule],
  controllers: [
    HealthController,
    assistantActionsController('social', {}, undefined, { reads: SOCIAL_ASSISTANT_READS }),
  ],
  providers: [{ provide: APP_GUARD, useClass: SocialAccessGuard }],
})
export class SocialApiModule {}
