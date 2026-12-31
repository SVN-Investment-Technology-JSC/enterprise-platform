import { Body, Controller, Get, HttpCode, HttpException, Post, Query, Req } from '@nestjs/common';
import type { CreateInventoryCommentRequest } from '@enterprise-platform/contracts-inventory';
import { InventoryCommentService } from '../application/inventory-comment.service.js';
import type { InventoryActor } from '../application/inventory.application.js';
import { toInventoryError } from '../domain/inventory.error.js';

interface InventoryRequest {
  inventoryActor?: InventoryActor;
}

/** Trao đổi và ý kiến trên chứng từ Kho. Đọc và gửi chỉ cần quyền vào Kho (xem InventoryAccessGuard). */
@Controller('v1/comments')
export class InventoryCommentController {
  constructor(private readonly comments: InventoryCommentService) {}

  @Get()
  list(@Req() request: InventoryRequest, @Query() query: { targetType?: string; targetId?: string }) {
    return this.execute(() => this.comments.list(this.actor(request), query));
  }

  @Post()
  @HttpCode(200)
  create(@Req() request: InventoryRequest, @Body() body: CreateInventoryCommentRequest) {
    return this.execute(() => this.comments.create(this.actor(request), body));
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
