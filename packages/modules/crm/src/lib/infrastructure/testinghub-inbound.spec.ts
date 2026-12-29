import type { TestinghubVolumeDetail } from '../domain/testinghub-inbound.js';
import { TestinghubInbound, type TestinghubInboundDeps } from './testinghub-inbound.js';

describe('TestinghubInbound: tạo dịch vụ còn thiếu ở Kho', () => {
  it('phiếu hơn 200 mã giá mới: gọi Kho theo lô 200', async () => {
    const codes = Array.from({ length: 450 }, (_, index) => `MA-${index}`);
    const detail = {
      id: '12',
      devices: [{ deviceType: 'MBA', indicators: codes.map((priceCode) => ({ priceCode, categoryName: 'Đo', quantity: 1, unitPrice: 1 })) }],
    } as unknown as TestinghubVolumeDetail;
    const created = new Set<string>();
    const createServices = jest.fn(async (_tenant: string, services: readonly { code: string }[]) => {
      services.forEach((service) => created.add(service.code));
    });
    const materialsByCode = jest.fn(async () => new Map([...created].map((code) => [code, {}])));
    const inbound = new TestinghubInbound({ createServices, materialsByCode } as unknown as TestinghubInboundDeps);
    await inbound['materialsOf']('t1', detail);
    expect(createServices.mock.calls.map(([, services]) => services.length)).toEqual([200, 200, 50]);
    expect([...created]).toEqual(codes);
  });
});
