import { CRM_ASSISTANT_ACTIONS, CRM_ASSISTANT_OUTLINES, CRM_ASSISTANT_READS } from '@enterprise-platform/contracts-crm';
import { CrmModule } from '@enterprise-platform/module-crm';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { CrmAccessGuard } from './crm-access.guard';
import { CrmCostRedactionInterceptor } from './crm-cost-redaction.interceptor';
import { HealthController } from './health.controller';

@Module({
  imports: [CrmModule],
  controllers: [
    HealthController,
    assistantActionsController('crm', CRM_ASSISTANT_ACTIONS, undefined, { reads: CRM_ASSISTANT_READS, outlines: CRM_ASSISTANT_OUTLINES }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: CrmAccessGuard },
    // Che giá vốn trong chi tiết đơn bán với người không có `crm.quote.cost.read` (KD-01).
    { provide: APP_INTERCEPTOR, useClass: CrmCostRedactionInterceptor },
  ],
})
export class CrmApiModule {}
