import { Body, Controller, Delete, Get, HttpCode, HttpException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type {
  CloseMaterialProposalRequest,
  CreateWarehouseMaterialProposalRequest,
  InternalMaterialProposalRequest,
  LinkMaterialProposalPurchaseRequest,
  MaterialProposalListQuery,
  RejectPurchaseOrderRequest,
  UpdateMaterialProposalRequest,
} from '@enterprise-platform/contracts-inventory';
import { MaterialProposalService } from '../application/material-proposal.service.js';
import type { InventoryActor } from '../application/inventory.application.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/**
 * Đề xuất vật tư. `v1/internal/...` do Bán hàng gọi (service-to-service); `v1/material-proposals` cho thủ kho:
 * đọc cần `inventory.read`, đóng và huỷ cần quyền ghi (mặc định của InventoryAccessGuard là `inventory.manage`).
 */
@Controller('v1')
export class MaterialProposalController {
  constructor(private readonly proposals: MaterialProposalService) {}

  @Post('internal/material-proposals')
  @HttpCode(200)
  create(@Req() request: InventoryRequest, @Body() body: InternalMaterialProposalRequest) {
    return this.execute(() => this.proposals.createFromSource(this.actor(request), body));
  }

  @Post('internal/material-proposals/cancel-by-source')
  @HttpCode(200)
  async cancelBySource(
    @Req() request: InventoryRequest,
    @Body() body: { sourceType?: string; sourceId?: string; note?: string },
  ) {
    const cancelled = await this.execute(() =>
      this.proposals.cancelBySource(this.actor(request), String(body?.sourceType ?? ''), String(body?.sourceId ?? ''), body?.note),
    );
    return { cancelled };
  }

  /** Thủ kho tạo đề xuất vật tư từ phiếu yêu cầu xuất đang thiếu hàng, hoặc tự lập. */
  @Post('material-proposals')
  @HttpCode(200)
  createByWarehouse(@Req() request: InventoryRequest, @Body() body: CreateWarehouseMaterialProposalRequest) {
    return this.execute(() => this.proposals.createFromWarehouse(this.actor(request), body));
  }

  @Get('material-proposals')
  list(@Req() request: InventoryRequest, @Query() query: MaterialProposalListQuery) {
    return this.execute(() => this.proposals.list(this.actor(request), query));
  }

  /** Người lập sửa nội dung đề xuất Bị từ chối (kể cả vừa thu hồi), rồi gửi duyệt lại. */
  @Patch('material-proposals/:id')
  update(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: UpdateMaterialProposalRequest) {
    return this.execute(() => this.proposals.update(this.actor(request), id, body));
  }

  @Post('material-proposals/:id/submit')
  @HttpCode(200)
  submit(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.proposals.submit(this.actor(request), id));
  }

  @Post('material-proposals/:id/approve')
  @HttpCode(200)
  approve(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.proposals.approve(this.actor(request), id));
  }

  @Post('material-proposals/:id/reject')
  @HttpCode(200)
  reject(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: RejectPurchaseOrderRequest) {
    return this.execute(() => this.proposals.reject(this.actor(request), id, body));
  }

  @Post('material-proposals/:id/withdraw')
  @HttpCode(200)
  withdraw(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.proposals.withdraw(this.actor(request), id));
  }

  @Post('material-proposals/:id/close')
  @HttpCode(200)
  close(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: CloseMaterialProposalRequest) {
    return this.execute(() => this.proposals.close(this.actor(request), id, body));
  }

  @Post('material-proposals/:id/cancel')
  @HttpCode(200)
  cancel(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: CloseMaterialProposalRequest) {
    return this.execute(() => this.proposals.cancel(this.actor(request), id, body));
  }

  @Post('material-proposals/:id/purchases')
  @HttpCode(200)
  linkPurchase(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: LinkMaterialProposalPurchaseRequest) {
    return this.execute(() => this.proposals.linkPurchase(this.actor(request), id, body));
  }

  @Delete('material-proposals/:id/purchases/:instanceId')
  unlinkPurchase(@Req() request: InventoryRequest, @Param('id') id: string, @Param('instanceId') instanceId: string) {
    return this.execute(() => this.proposals.unlinkPurchase(this.actor(request), id, instanceId));
  }

  private actor(request: InventoryRequest): InventoryActor {
    if (!request.inventoryActor) {
      throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted inventory context.' }, 401);
    }
    return request.inventoryActor;
  }

  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      const known = toInventoryError(error);
      if (!known) throw error;
      throw new HttpException({ ...known.details, statusCode: known.statusCode, code: known.code, message: known.message }, known.statusCode);
    }
  }
}
