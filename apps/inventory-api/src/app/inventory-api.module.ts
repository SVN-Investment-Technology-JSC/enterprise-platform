import { INVENTORY_ASSISTANT_READS } from '@enterprise-platform/contracts-inventory';
import { InventoryModule } from '@enterprise-platform/module-inventory';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { InventoryAccessGuard } from './inventory-access.guard';
import { InventoryCostRedactionInterceptor } from './inventory-cost-redaction.interceptor';
import { HealthController } from './health.controller';
import { InventoryDataImportController } from './inventory-data-import.controller';

@Module({
  imports: [InventoryModule],
  controllers: [
    HealthController,
    InventoryDataImportController,
    assistantActionsController('inventory', {}, undefined, { reads: INVENTORY_ASSISTANT_READS }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: InventoryAccessGuard },
    // Che giá vốn với người không có `inventory.cost.read` (xem KHO-01 trong báo cáo rà soát RBAC).
    { provide: APP_INTERCEPTOR, useClass: InventoryCostRedactionInterceptor },
  ],
})
export class InventoryApiModule {}
