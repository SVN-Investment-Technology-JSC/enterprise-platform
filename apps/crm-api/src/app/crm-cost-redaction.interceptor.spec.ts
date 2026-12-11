import type { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { CrmCostRedactionInterceptor } from './crm-cost-redaction.interceptor';

describe('CrmCostRedactionInterceptor', () => {
  const order = {
    id: 'o1',
    lines: [{ lineNo: 1, estUnitCost: 7, actualCost: 9, unitPrice: 20, quantity: 2 }],
    deliveries: [{ id: 'd1', lines: [{ lineNo: 1, actualCost: 5, deliveredQuantity: 1 }] }],
  };
  const withoutCost = {
    id: 'o1',
    lines: [{ lineNo: 1, unitPrice: 20, quantity: 2 }],
    deliveries: [{ id: 'd1', lines: [{ lineNo: 1, deliveredQuantity: 1 }] }],
  };
  const run = async (actor: Record<string, unknown> | undefined, path: string) => {
    const context = { switchToHttp: () => ({ getRequest: () => ({ path, crmActor: actor }) }) } as unknown as ExecutionContext;
    return lastValueFrom(new CrmCostRedactionInterceptor().intercept(context, { handle: () => of(structuredClone(order)) }));
  };
  const reader = { isTenantAdmin: false, canViewQuoteCost: false, canWriteQuote: false, canApproveQuote: false, canManage: false };

  it('người chỉ có crm.read: chi tiết đơn không còn giá vốn bình quân và giá vốn thực tế', async () => {
    expect(await run(reader, '/api/crm/v1/orders/o1')).toEqual(withoutCost);
  });

  it('người có quyền xem giá vốn (trực tiếp, hoặc qua lập báo giá, duyệt, quản trị) vẫn thấy đủ như trước', async () => {
    for (const actor of [{ ...reader, canViewQuoteCost: true }, { ...reader, canWriteQuote: true }, { ...reader, canApproveQuote: true }, { ...reader, canManage: true }, { ...reader, isTenantAdmin: true }])
      expect(await run(actor, '/api/crm/v1/orders/o1')).toEqual(order);
  });

  it('đường khác và đường nội bộ giữa các service không bị che', async () => {
    expect(await run(reader, '/api/crm/v1/customers/c1')).toEqual(order);
    expect(await run(reader, '/api/crm/v1/internal/orders/o1')).toEqual(order);
    expect(await run(undefined, '/api/crm/v1/orders/o1')).toEqual(order);
  });
});
