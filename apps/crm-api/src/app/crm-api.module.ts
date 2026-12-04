import { CRM_ASSISTANT_ACTIONS, CRM_ASSISTANT_READS } from '@enterprise-platform/contracts-crm';
import { CrmModule } from '@enterprise-platform/module-crm';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CrmAccessGuard } from './crm-access.guard';
import { HealthController } from './health.controller';

@Module({
  imports: [CrmModule],
  controllers: [
    HealthController,
    assistantActionsController('crm', CRM_ASSISTANT_ACTIONS, undefined, { reads: CRM_ASSISTANT_READS }),
  ],
  providers: [{ provide: APP_GUARD, useClass: CrmAccessGuard }],
})
export class CrmApiModule {}
