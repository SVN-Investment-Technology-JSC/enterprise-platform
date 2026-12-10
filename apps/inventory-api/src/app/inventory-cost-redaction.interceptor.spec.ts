import type { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { InventoryCostRedactionInterceptor } from './inventory-cost-redaction.interceptor';

describe('InventoryCostRedactionInterceptor', () => {
  const body = { rows: [{ code: 'A', avgCost: 10, stockValue: 100, onHand: 3 }] };
  const run = async (actor: Record<string, unknown> | undefined, path = '/api/inventory/v1/reports/stock') => {
    const context = { switchToHttp: () => ({ getRequest: () => ({ path, inventoryActor: actor }) }) } as unknown as ExecutionContext;
    return lastValueFrom(new InventoryCostRedactionInterceptor().intercept(context, { handle: () => of(structuredClone(body)) }));
  };

  it('người không có cost.read không thấy giá vốn', async () => {
    expect(await run({ canManage: false, canReadCost: false })).toEqual({ rows: [{ code: 'A', onHand: 3 }] });
  });

  it('người có cost.read (hoặc quản lý kho, quản trị) vẫn thấy đủ như trước', async () => {
    expect(await run({ canManage: false, canReadCost: true })).toEqual(body);
    expect(await run({ canManage: true })).toEqual(body);
  });

  it('đường nội bộ giữa các service và request không qua guard không bị che', async () => {
    expect(await run({ canManage: false }, '/api/inventory/v1/internal/requisitions')).toEqual(body);
    expect(await run(undefined)).toEqual(body);
  });
});
