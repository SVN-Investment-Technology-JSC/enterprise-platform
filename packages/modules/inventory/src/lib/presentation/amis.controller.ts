import { Body, Controller, Delete, Get, HttpCode, HttpException, Post, Put, Query, Req } from '@nestjs/common';
import type { SaveAmisConnectionRequest } from '@enterprise-platform/contracts-inventory';
import { AmisService } from '../application/amis.service.js';
import type { InventoryActor } from '../application/inventory.application.js';
import { InventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

const optionalNumber = (value?: string): number | undefined => (value === undefined || value === '' ? undefined : Number(value));

/**
 * Kết nối MISA AMIS Kế toán (docs/amis-ke-toan.md). Đọc cần `inventory.read`; ghi (PUT/POST/DELETE) rơi về `inventory.manage` ở guard
 * của inventory-api. `v1/internal/amis/tick` chỉ cho dịch vụ nội bộ (worker, service token + `x-tenant-id`).
 */
@Controller('v1')
export class AmisController {
  constructor(private readonly amis: AmisService) {}

  @Get('amis/status')
  status(@Req() request: InventoryRequest) {
    return this.execute(() => this.amis.status(this.actor(request)));
  }

  @Put('amis/connection')
  save(@Req() request: InventoryRequest, @Body() body: SaveAmisConnectionRequest) {
    return this.execute(() => this.amis.saveConnection(this.actor(request), body));
  }

  @Delete('amis/connection')
  disconnect(@Req() request: InventoryRequest) {
    return this.execute(() => this.amis.disconnect(this.actor(request)));
  }

  @Post('amis/test')
  @HttpCode(200)
  test(@Req() request: InventoryRequest) {
    return this.execute(() => this.amis.test(this.actor(request)));
  }

  @Post('amis/sync')
  @HttpCode(202)
  sync(@Req() request: InventoryRequest, @Query('full') full?: string) {
    return this.execute(() => this.amis.startSync(this.actor(request), full === '1' || full === 'true'));
  }

  @Get('amis/runs')
  runs(@Req() request: InventoryRequest) {
    return this.execute(() => this.amis.runs(this.actor(request)));
  }

  @Get('amis/reconciliation')
  reconciliation(
    @Req() request: InventoryRequest,
    @Query('kind') kind?: string,
    @Query('state') state?: string,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.execute(() =>
      this.amis.reconciliation(this.actor(request), { kind, state, q, limit: optionalNumber(limit), offset: optionalNumber(offset) }),
    );
  }

  @Get('amis/balances')
  balances(
    @Req() request: InventoryRequest,
    @Query('q') q?: string,
    @Query('stockCode') stockCode?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.execute(() =>
      this.amis.balances(this.actor(request), { q, stockCode, limit: optionalNumber(limit), offset: optionalNumber(offset) }),
    );
  }

  /** Worker gõ cửa định kỳ; đến hạn thì chạy nền và trả ngay. */
  @Post('internal/amis/tick')
  @HttpCode(202)
  tick(@Req() request: InventoryRequest) {
    return this.execute(() => this.amis.tick(this.actor(request).tenantId));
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
      if (!(error instanceof InventoryError)) throw error;
      throw new HttpException({ ...error.details, statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
    }
  }
}
