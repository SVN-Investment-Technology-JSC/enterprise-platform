import { Body, Controller, Get, HttpCode, HttpException, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type {
  CancelPurchaseOrderRequest,
  PurchaseOrderListQuery,
  ReceivePurchaseOrderRequest,
  RejectPurchaseOrderRequest,
  SavePurchaseOrderRequest,
  SaveSupplierRequest,
  SupplierListQuery,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from '../application/inventory.application.js';
import { PurchasingService } from '../application/purchasing.service.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/**
 * Nhà cung cấp và đơn mua của Kho. Đọc cần `inventory.read`; ghi cần quyền ghi phát sinh kho
 * (khai ở `InventoryAccessGuard`).
 */
@Controller('v1')
export class PurchasingController {
  constructor(private readonly purchasing: PurchasingService) {}

  @Get('suppliers')
  listSuppliers(@Req() request: InventoryRequest, @Query() query: SupplierListQuery) {
    return this.execute(() => this.purchasing.listSuppliers(this.actor(request), query));
  }

  @Post('suppliers')
  @HttpCode(200)
  createSupplier(@Req() request: InventoryRequest, @Body() body: SaveSupplierRequest) {
    return this.execute(() => this.purchasing.createSupplier(this.actor(request), body));
  }

  @Patch('suppliers/:id')
  updateSupplier(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: Partial<SaveSupplierRequest>) {
    return this.execute(() => this.purchasing.updateSupplier(this.actor(request), id, body));
  }

  @Get('purchase-orders')
  listOrders(@Req() request: InventoryRequest, @Query() query: PurchaseOrderListQuery) {
    return this.execute(() => this.purchasing.listOrders(this.actor(request), query));
  }

  /** Khai trước `:id` để "demand" không bị hiểu là mã đơn. */
  @Get('purchase-orders/demand')
  demand(@Req() request: InventoryRequest) {
    return this.execute(() => this.purchasing.demand(this.actor(request)));
  }

  @Get('purchase-orders/:id')
  getOrder(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.purchasing.getOrder(this.actor(request), id));
  }

  @Post('purchase-orders')
  @HttpCode(200)
  createOrder(@Req() request: InventoryRequest, @Body() body: SavePurchaseOrderRequest) {
    return this.execute(() => this.purchasing.createOrder(this.actor(request), body));
  }

  @Put('purchase-orders/:id')
  replaceOrder(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: SavePurchaseOrderRequest) {
    return this.execute(() => this.purchasing.replaceOrder(this.actor(request), id, body));
  }

  @Post('purchase-orders/:id/submit')
  @HttpCode(200)
  submit(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.purchasing.submitOrder(this.actor(request), id));
  }

  @Post('purchase-orders/:id/approve')
  @HttpCode(200)
  approve(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.purchasing.approveOrder(this.actor(request), id));
  }

  @Post('purchase-orders/:id/reject')
  @HttpCode(200)
  reject(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: RejectPurchaseOrderRequest) {
    return this.execute(() => this.purchasing.rejectOrder(this.actor(request), id, body));
  }

  @Post('purchase-orders/:id/withdraw')
  @HttpCode(200)
  withdraw(@Req() request: InventoryRequest, @Param('id') id: string) {
    return this.execute(() => this.purchasing.withdrawOrder(this.actor(request), id));
  }

  @Post('purchase-orders/:id/receive')
  @HttpCode(200)
  receive(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: ReceivePurchaseOrderRequest) {
    return this.execute(() => this.purchasing.receive(this.actor(request), id, body));
  }

  @Post('purchase-orders/:id/cancel')
  @HttpCode(200)
  cancel(@Req() request: InventoryRequest, @Param('id') id: string, @Body() body: CancelPurchaseOrderRequest) {
    return this.execute(() => this.purchasing.cancelOrder(this.actor(request), id, body));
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
