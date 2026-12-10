import { canViewQuoteCost, type CrmActor } from '@enterprise-platform/module-crm';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

/** Trường giá vốn theo từng nhóm đường dẫn: chỉ che đúng nơi tên trường mang nghĩa giá vốn. */
const COST_RULES: readonly { readonly test: RegExp; readonly keys: ReadonlySet<string> }[] = [
  // Chi tiết đơn bán và đợt giao: giá vốn bình quân lúc lập, giá vốn thực tế từ chứng từ xuất.
  { test: /\/v1\/orders(\/|$)/, keys: new Set(['estUnitCost', 'actualCost']) },
];

export function redactCostKeys<T>(value: T, keys: ReadonlySet<string>): T {
  if (Array.isArray(value)) return value.map((item) => redactCostKeys(item, keys)) as unknown as T;
  if (value === null || typeof value !== 'object') return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (!keys.has(key)) out[key] = redactCostKeys(child, keys);
  }
  return out as T;
}

/**
 * Che giá vốn trong câu trả lời của API Bán hàng với người không có `crm.quote.cost.read` (người lập, duyệt báo giá, quản trị bán hàng
 * và quản trị tenant có sẵn qua quyền bao hàm). Báo giá, PAKD, dashboard, báo cáo tự che ở service; đây là phần đơn bán.
 * Đường nội bộ giữa các service không bị che.
 */
@Injectable()
export class CrmCostRedactionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{ path?: string; crmActor?: CrmActor }>();
    const actor = request.crmActor;
    const path = request.path ?? '';
    if (!actor || path.includes('/v1/internal/') || canViewQuoteCost(actor)) return next.handle();
    const rule = COST_RULES.find((candidate) => candidate.test.test(path));
    if (!rule) return next.handle();
    return next.handle().pipe(map((body) => redactCostKeys(body, rule.keys)));
  }
}
