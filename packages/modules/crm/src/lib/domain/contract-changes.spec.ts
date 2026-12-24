import type { ContractLine } from '@enterprise-platform/contracts-crm';
import { contractHeaderChanges, contractLineChanges, paymentTermChanges, type ContractHeader } from './contract-changes.js';

const header = (patch: Partial<ContractHeader> = {}): ContractHeader => ({
  type: 'SALE',
  customerId: 'c1',
  customerName: 'Công ty A',
  title: 'Hợp đồng A',
  signedDate: null,
  validFrom: '2026-01-01',
  validTo: null,
  value: 100,
  warrantyMonths: null,
  warehouseCode: null,
  ownerUserId: 'u1',
  note: null,
  ...patch,
});
const line = (patch: Partial<ContractLine> = {}): ContractLine => ({
  id: 'l1',
  lineNo: 1,
  materialId: 'm1',
  materialCode: 'CAP',
  materialName: 'Cáp đồng',
  unit: 'Cái',
  materialKind: 'STOCK',
  quantity: 10,
  unitPrice: 100,
  vatRate: 10,
  discountPercent: 0,
  lineAmount: 1000,
  note: null,
  ...patch,
});
const term = { name: 'Ký', percent: 30, amount: 30, condition: 'SIGN' as const, dueDate: null, dueDays: null, note: null };

describe('thay đổi khi sửa hợp đồng', () => {
  it('phần đầu: chỉ trường đổi; khách ghi tên, người phụ trách ghi id', () => {
    expect(contractHeaderChanges(header(), header())).toEqual([]);
    expect(contractHeaderChanges(header(), header({ title: 'B', customerId: 'c2', customerName: 'Công ty B', ownerUserId: 'u2' }))).toEqual([
      { field: 'title', from: 'Hợp đồng A', to: 'B' },
      { field: 'customer', from: 'Công ty A', to: 'Công ty B' },
      { field: 'owner', from: 'u1', to: 'u2' },
    ]);
  });

  it('dòng: so theo mặt hàng và đơn vị, không theo id; có dòng thêm, bỏ, ô đổi', () => {
    expect(contractLineChanges([line()], [line({ id: 'moi', lineNo: 2 })])).toEqual([]);
    expect(
      contractLineChanges(
        [line(), line({ materialId: 'm2', materialName: 'Bảo trì', unit: 'Gói', quantity: null })],
        [line({ unitPrice: 90, discountPercent: 10 }), line({ materialId: 'm3', materialName: 'Tủ điện', quantity: 2 })],
      ),
    ).toEqual([
      { field: 'lineRemoved', subject: 'Bảo trì (Gói)', from: null, to: null },
      { field: 'lineUnitPrice', subject: 'Cáp đồng (Cái)', from: 100, to: 90 },
      { field: 'lineDiscountPercent', subject: 'Cáp đồng (Cái)', from: 0, to: 10 },
      { field: 'lineAdded', subject: 'Tủ điện (Cái)', from: null, to: 2 },
    ]);
  });

  it('đợt thanh toán: số tiền của đợt phần trăm đổi theo giá trị thì không tính là đổi', () => {
    expect(paymentTermChanges([term], [{ ...term, amount: 60 }])).toEqual([]);
    expect(paymentTermChanges([], [{ ...term, dueDate: '2026-12-31', dueDays: 5 }])).toEqual([
      { field: 'paymentTerms', from: null, to: 'Ký: 30%, Khi ký hợp đồng, hạn 31/12/2026, sau 5 ngày' },
    ]);
  });
});
