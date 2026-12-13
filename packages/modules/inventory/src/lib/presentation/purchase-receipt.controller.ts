import { Body, Controller, Get, HttpException, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { ReceivePurchaseRequest } from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from '../application/inventory.application.js';
import { PurchaseReceiptService } from '../application/purchase-receipt.service.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/**
 * Nhập mua theo hồ sơ mua của Quy trình (`v1/purchase-receipts`). Quyền ở guard của inventory-api: nhập cần
 * `inventory.transaction.write`, xem danh sách cần `inventory.read`; service kiểm lại quyền ghi trên actor.
 */
@Controller('v1/purchase-receipts')
export class PurchaseReceiptController {
  constructor(private readonly purchases: PurchaseReceiptService) {}

  /** Hồ sơ mua còn phải nhập (đọc từ Quy trình bằng service token); `?all=1` gồm cả hồ sơ đã nhập đủ. */
  @Get()
  list(@Req() request: InventoryRequest, @Query('all') all?: string) {
    return this.execute(() => this.purchases.list(this.actor(request), all === '1' || all === 'true'));
  }

  /** 201 khi vừa nhập; 200 khi gọi lại cùng khoá cùng nội dung (trả phiếu cũ). */
  @Post(':orderCode/receive')
  async receive(
    @Req() request: InventoryRequest,
    @Param('orderCode') orderCode: string,
    @Body() body: ReceivePurchaseRequest,
    @Res({ passthrough: true }) response: { status(code: number): unknown },
  ) {
    const result = await this.execute(() => this.purchases.receive(this.actor(request), orderCode, body));
    response.status(result.replayed ? 200 : 201);
    return result;
  }

  private actor(request: InventoryRequest): InventoryActor {
    if (!request.inventoryActor) {
      throw new HttpException(
        { statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted inventory context.' },
        401,
      );
    }
    return request.inventoryActor;
  }

  private async execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
    try {
      return await operation();
    } catch (error) {
      const known = toInventoryError(error);
      if (!known) throw error;
      throw new HttpException(
        { ...known.details, statusCode: known.statusCode, code: known.code, message: known.message },
        known.statusCode,
      );
    }
  }
}
