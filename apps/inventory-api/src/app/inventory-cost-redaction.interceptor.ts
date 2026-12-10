import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { redactInventoryCost, type InventoryActor } from '@enterprise-platform/module-inventory';

/** Cùng luật với `canSeeCost` của module Kho: có cờ xem giá vốn, hoặc (chưa có cờ) là người quản lý. */
const actorCanSeeCost = (actor: InventoryActor): boolean => actor.canReadCost === true || (actor.canReadCost === undefined && actor.canManage === true);

/**
 * Che giá vốn trong mọi câu trả lời của API Kho với người không có `inventory.cost.read` (quản trị tenant và người quản lý kho luôn có).
 * Đi sau guard nên `request.inventoryActor` đã có. Đường nội bộ giữa các service (actor hệ thống, không có phiên người dùng) không bị che.
 */
@Injectable()
export class InventoryCostRedactionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{ path?: string; inventoryActor?: InventoryActor }>();
    const actor = request.inventoryActor;
    if (!actor || (request.path ?? '').includes('/v1/internal/') || actorCanSeeCost(actor)) return next.handle();
    return next.handle().pipe(map((body) => redactInventoryCost(body)));
  }
}
