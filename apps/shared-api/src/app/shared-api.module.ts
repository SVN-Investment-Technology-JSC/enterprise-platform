import { SHARED_ASSISTANT_READS } from '@enterprise-platform/contracts-shared';
import { SharedModule } from '@enterprise-platform/module-shared';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { SharedAccessGuard } from './shared-access.guard';

@Module({
  imports: [SharedModule],
  controllers: [HealthController, assistantActionsController('shared', {}, undefined, { reads: SHARED_ASSISTANT_READS })],
  providers: [{ provide: APP_GUARD, useClass: SharedAccessGuard }],
})
export class SharedApiModule {}
