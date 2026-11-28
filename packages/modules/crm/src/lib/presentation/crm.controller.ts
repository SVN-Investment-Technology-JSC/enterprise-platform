import type { CrmStatus } from '@enterprise-platform/contracts-crm';
import { Controller, Get, Inject, Req } from '@nestjs/common';
import { crmCapabilities } from '../application/crm-actor.js';
import { CRM_DIAGNOSTICS, type CrmDiagnostics } from '../application/crm-store.port.js';
import { FINANCE_ACCESS_READER, type FinanceAccessReader } from '../application/finance-access.port.js';
import {
  INVENTORY_ACCESS_READER,
  NO_INVENTORY_ACCESS,
  type InventoryAccessReader,
} from '../application/inventory-access.port.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

export type { CrmRequest } from './crm-http.js';

@Controller('v1')
export class CrmController {
  constructor(
    @Inject(CRM_DIAGNOSTICS) private readonly diagnostics: CrmDiagnostics,
    @Inject(INVENTORY_ACCESS_READER) private readonly inventory: InventoryAccessReader,
    @Inject(FINANCE_ACCESS_READER) private readonly finance: FinanceAccessReader,
  ) {}

  /** Mức sẵn sàng của phân hệ và quyền của người đang đăng nhập (chỉ để ẩn hiện). */
  @Get('status')
  status(@Req() request: CrmRequest): Promise<CrmStatus> {
    return runCrm(async () => {
      const actor = crmActor(request);
      const schema = await this.diagnostics.schemaStatus(actor.tenantId);
      const who = { tenantId: actor.tenantId, userId: actor.userId, sessionId: actor.sessionId };
      // Chỉ để ẩn hiện nút Kho và nút "Xem phiếu thu"; lỗi đọc thì cờ là false, không làm hỏng status.
      const [inventory, canViewFinanceVouchers] = await Promise.all([
        this.inventory.read(who).catch(() => NO_INVENTORY_ACCESS),
        this.finance.canViewVouchers(who).catch(() => false),
      ]);
      return {
        tenantId: actor.tenantId,
        userId: actor.userId,
        ...schema,
        capabilities: crmCapabilities(actor),
        inventoryEntitled: inventory.inventoryEntitled,
        canAccessInventory: inventory.canAccessInventory,
        canViewFinanceVouchers,
      };
    });
  }
}
