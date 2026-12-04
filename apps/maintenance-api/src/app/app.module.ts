import { MAINTENANCE_ASSISTANT_ACTIONS, MAINTENANCE_ASSISTANT_READS } from '@enterprise-platform/contracts-maintenance';
import { MaintenanceModule } from '@enterprise-platform/module-maintenance';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { MaintenanceIntegrationController } from './maintenance-integration.controller';
import { MaintenanceDataImportController } from './maintenance-data-import.controller';
import { MaintenanceAccessGuard } from './maintenance-access.guard';
import { TenantOrganizationContextClient } from './tenant-organization-context.client';

@Module({
  imports: [MaintenanceModule],
  controllers: [
    AppController,
    MaintenanceIntegrationController,
    MaintenanceDataImportController,
    assistantActionsController('maintenance', MAINTENANCE_ASSISTANT_ACTIONS, undefined, { reads: MAINTENANCE_ASSISTANT_READS }),
  ],
  providers: [
    TenantOrganizationContextClient,
    { provide: APP_GUARD, useClass: MaintenanceAccessGuard },
  ],
})
export class AppModule {}
