import { Controller, Get, HttpException, Param, Query, Req } from '@nestjs/common';
import type { StockLevelSortKey, StockLevelStatus } from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from '../application/inventory.application.js';
import { InventoryInsightService } from '../application/inventory-insight.service.js';
import { InventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/** Tham số số từ query string; rỗng coi như không truyền, chuỗi sai thành NaN để service dùng mặc định. */
function numeric(value: string | undefined): number | undefined {
  return value === undefined || value.trim() === '' ? undefined : Number(value);
}

/**
 * Định mức tồn và tra cứu theo mã quét. Chỉ GET nên guard của inventory-api chỉ đòi `inventory.read`.
 *
 * - `GET v1/stock-levels?search=&status=&needOrder=&category=&warehouseCode=&sort=&direction=&limit=&offset=`
 * - `GET v1/lookup/:code` — hồ sơ sản phẩm theo mã (mã QR in từ Kho là chính mã sản phẩm), mã vạch, mã QR của thiết
 *   bị hay số serial; 404 khi không có, danh sách `candidates` khi nhiều mặt hàng khớp.
 * - `GET v1/internal/lookup/:code` — như trên cho ứng dụng quét bên ngoài dùng service token; không trả giá vốn.
 */
@Controller('v1')
export class InventoryInsightController {
  constructor(private readonly insight: InventoryInsightService) {}

  @Get('stock-levels')
  stockLevels(
    @Req() request: InventoryRequest,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('needOrder') needOrder?: string,
    @Query('category') category?: string,
    @Query('warehouseCode') warehouseCode?: string,
    @Query('sort') sort?: string,
    @Query('direction') direction?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.execute(() =>
      this.insight.stockLevels(this.actor(request), {
        search,
        status: (status || undefined) as StockLevelStatus | undefined,
        needOrder: needOrder === 'true' || needOrder === '1',
        category,
        warehouseCode,
        sort: (sort || undefined) as StockLevelSortKey | undefined,
        direction: direction === 'desc' ? 'desc' : direction === 'asc' ? 'asc' : undefined,
        limit: numeric(limit),
        offset: numeric(offset),
      }),
    );
  }

  @Get('lookup/:code')
  lookup(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.insight.lookup(this.actor(request), code));
  }

  @Get('internal/lookup/:code')
  internalLookup(@Req() request: InventoryRequest, @Param('code') code: string) {
    return this.execute(() => this.insight.lookup(this.actor(request), code, { includeCost: false }));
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
      if (!(error instanceof InventoryError)) throw error;
      throw new HttpException(
        { ...error.details, statusCode: error.statusCode, code: error.code, message: error.message },
        error.statusCode,
      );
    }
  }
}
