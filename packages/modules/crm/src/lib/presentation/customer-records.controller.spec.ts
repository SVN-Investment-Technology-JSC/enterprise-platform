import { CustomerRecordsController } from './customer-records.controller.js';

describe('GET /v1/customer-records', () => {
  it('gộp hợp đồng, báo giá, tệp của khách và cộng tổng số dòng', async () => {
    const page = (total: number, item: object) => ({ list: async () => ({ items: [item], total }), listAll: async () => ({ items: [item], total }) }) as never;
    const controller = new CustomerRecordsController(
      page(2, { code: 'BG-01', quoteName: 'Vật tư', customerName: 'Khách A', status: 'DRAFT', totalAmount: 5, updatedAt: '2026-12-01' }),
      page(1, { code: 'HD-01', title: 'Mua bán', customerName: 'Khách A', status: 'ACTIVE', value: 9, validFrom: '2026-03-01', validTo: null, updatedAt: '2026-12-02' }),
      page(1, { kind: 'document', customerName: 'Khách A', name: 'hop-dong.pdf', date: '2022-01-01' }),
    );
    await expect(controller.list({ crmActor: {} } as never)).resolves.toEqual({
      items: [
        { kind: 'contract', customerName: 'Khách A', name: 'HD-01 · Mua bán', status: 'Hiệu lực', contractValue: 9, validFrom: '2026-03-01', validTo: null },
        { kind: 'quote', customerName: 'Khách A', name: 'BG-01 · Vật tư', status: 'Nháp', quoteAmount: 5, date: '2026-12-01' },
        { kind: 'document', customerName: 'Khách A', name: 'hop-dong.pdf', date: '2022-01-01' },
      ],
      nextCursor: null,
      total: 4,
    });
  });
});
