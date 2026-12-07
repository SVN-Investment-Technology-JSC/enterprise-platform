import { FINANCE_ASSISTANT_ACTIONS, FINANCE_ASSISTANT_EXTRACTS, FINANCE_ASSISTANT_READS } from '@enterprise-platform/contracts-finance';
import { FinanceModule } from '@enterprise-platform/module-finance';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FinanceAccessGuard } from './finance-access.guard';
import { HealthController } from './health.controller';

@Module({
  imports: [FinanceModule],
  controllers: [
    HealthController,
    assistantActionsController('finance', FINANCE_ASSISTANT_ACTIONS, undefined, {
      reads: FINANCE_ASSISTANT_READS,
      extracts: FINANCE_ASSISTANT_EXTRACTS,
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: FinanceAccessGuard }],
})
export class FinanceApiModule {}
