import type { PurchaseDemandLine } from '@enterprise-platform/contracts-inventory';
import { allocateSources, draftError, draftLinesFromDemand, draftSubtotal, requestFromDraft, resolveStockSubTab, suggestedSupplierId } from '@enterprise-platform/feature-inventory';

const demand = (id: string, code: string, material: string, remaining: number, neededOn: string | null): PurchaseDemandLine => ({
  proposalId: `p-${code}`,
  proposalCode: code,
  proposalLineId: id,
  sourceCode: null,
  materialCode: material,
  materialName: `Tên ${material}`,
  unit: 'Cái',
  needed: remaining,
  ordered: 0,
  remaining,
  neededOn,
  warehouseCode: null,
  incoming: 0,
  lastSupplier: null,
  lastUnitPrice: null,
});

describe('purchasing.model', () => {
  it('gộp các dòng nhu cầu cùng vật tư thành một dòng mua với tổng còn thiếu', () => {
    const lines = draftLinesFromDemand([
      demand('l1', 'DXVT-1', 'X', 40, '2027-01-05'),
      demand('l2', 'DXVT-2', 'X', 30, '2027-01-10'),
      demand('l3', 'DXVT-3', 'Y', 5, null),
    ]);
    expect(lines.map((line) => [line.materialCode, line.quantity, line.sources.length])).toEqual([
      ['X', '70', 2],
      ['Y', '5', 1],
    ]);
  });

  it('chia số lượng mua cho nguồn theo ngày cần sớm nhất trước, phần dư là mua dự phòng', () => {
    const [line] = draftLinesFromDemand([demand('l2', 'DXVT-2', 'X', 30, '2027-01-10'), demand('l1', 'DXVT-1', 'X', 40, '2027-01-05')]);
    expect(allocateSources(line.sources, 50)).toEqual([
      { proposalLineId: 'l1', quantity: 40 },
      { proposalLineId: 'l2', quantity: 10 },
    ]);
    expect(allocateSources(line.sources, 100)).toEqual([
      { proposalLineId: 'l1', quantity: 40 },
      { proposalLineId: 'l2', quantity: 30 },
    ]);
    expect(allocateSources(line.sources, 0)).toEqual([]);
  });

  it('kiểm bản nháp: thiếu NCC, thiếu dòng, số lượng, VAT', () => {
    const [line] = draftLinesFromDemand([demand('l1', 'DXVT-1', 'X', 4, null)]);
    expect(draftError('', [line])).toBe('Chọn nhà cung cấp.');
    expect(draftError('s1', [])).toBe('Thêm ít nhất một vật tư vào đơn.');
    expect(draftError('s1', [{ ...line, quantity: '0' }])).toBe('Số lượng của X phải lớn hơn 0.');
    expect(draftError('s1', [{ ...line, vat: '120' }])).toBe('Thuế VAT của X phải từ 0 đến 100.');
    expect(draftError('s1', [line])).toBeUndefined();
  });

  it('tính tổng tiền hàng và dựng yêu cầu gửi máy chủ', () => {
    const [line] = draftLinesFromDemand([demand('l1', 'DXVT-1', 'X', 4, null)]);
    const priced = { ...line, quantity: '2,5', unitPrice: '1000', vat: '8' };
    expect(draftSubtotal([priced])).toBe(2500);
    expect(requestFromDraft({ supplierId: 's1', expectedOn: '', note: ' ghi chú ' }, [priced])).toEqual({
      supplierId: 's1',
      expectedOn: null,
      note: 'ghi chú',
      lines: [{ materialCode: 'X', quantity: 2.5, unitPrice: 1000, vatRate: 8, note: null, sources: [{ proposalLineId: 'l1', quantity: 2.5 }] }],
    });
  });
});

import { purchaseApprovalError } from '@enterprise-platform/feature-inventory';

describe('purchaseApprovalError', () => {
  const base = { mode: 'NOT_APPLICABLE', requirement: 'ANY', allowSelfApproval: false, userIds: [] } as const;
  it('không qua duyệt thì không cần người duyệt', () => {
    expect(purchaseApprovalError(base)).toBe('');
  });
  it('theo chức danh cần chức danh; song song cần thêm chức danh thứ hai', () => {
    expect(purchaseApprovalError({ ...base, mode: 'POSITION' })).toBe('Chọn chức danh duyệt.');
    expect(purchaseApprovalError({ ...base, mode: 'POSITION', positionId: 'p1' })).toBe('');
    expect(purchaseApprovalError({ ...base, mode: 'POSITION', requirement: 'ALL', positionId: 'p1' })).toBe('Duyệt song song cần thêm chức danh thứ hai.');
    expect(purchaseApprovalError({ ...base, mode: 'POSITION', requirement: 'ALL', positionId: 'p1', fallbackPositionId: 'p2' })).toBe('');
  });
  it('đích danh cần người; song song cần đủ hai người', () => {
    expect(purchaseApprovalError({ ...base, mode: 'USERS' })).toBe('Chọn người duyệt.');
    expect(purchaseApprovalError({ ...base, mode: 'USERS', requirement: 'ALL', userIds: ['u1'] })).toBe('Duyệt song song cần chọn đủ hai người.');
    expect(purchaseApprovalError({ ...base, mode: 'USERS', requirement: 'ALL', userIds: ['u1', 'u2'] })).toBe('');
  });
});

describe('Gợi ý khi tạo đơn từ nhu cầu cần mua', () => {
  const withHistory = (id: string, supplierId: string | null, price: number | null) => ({
    proposalId: 'p',
    proposalCode: 'DXVT-1',
    proposalLineId: id,
    sourceCode: null,
    materialCode: 'X',
    materialName: 'X',
    unit: 'Cái',
    needed: 5,
    ordered: 0,
    remaining: 5,
    neededOn: null,
    warehouseCode: null,
    incoming: 0,
    lastSupplier: supplierId ? { id: supplierId, code: supplierId, name: supplierId } : null,
    lastUnitPrice: price,
  });

  it('điền sẵn đơn giá của lần mua gần nhất và chọn nhà cung cấp được nhắc nhiều nhất', () => {
    const demand = [withHistory('l1', 's1', 900), withHistory('l2', 's2', 1100), withHistory('l3', 's1', 900)];
    expect(draftLinesFromDemand(demand)[0].unitPrice).toBe('900');
    expect(suggestedSupplierId(demand)).toBe('s1');
  });

  it('chưa từng mua thì để trống', () => {
    const demand = [withHistory('l1', null, null)];
    expect(draftLinesFromDemand(demand)[0].unitPrice).toBe('');
    expect(suggestedSupplierId(demand)).toBe('');
  });

  it('gửi Mua cho kèm đối tượng khi có', () => {
    const request = requestFromDraft({ supplierId: 's1', note: '', purpose: 'PROJECT', purposeRefs: [{ type: 'PROJECT', code: 'DA-1' }] }, []);
    expect(request.purpose).toBe('PROJECT');
    expect(request.purposeRefs).toEqual([{ type: 'PROJECT', code: 'DA-1' }]);
  });
});

describe('Điều hướng tab con Kho hàng', () => {
  it('hash cũ #stock/purchase-demand chuyển về tab Đơn mua, nơi có khối Nhu cầu cần mua', () => {
    expect(resolveStockSubTab('purchase-demand')).toBe('purchase-orders');
    expect(resolveStockSubTab('purchase-orders')).toBe('purchase-orders');
    expect(resolveStockSubTab('suppliers')).toBe('suppliers');
    expect(resolveStockSubTab('khong-co')).toBeUndefined();
    expect(resolveStockSubTab(undefined)).toBeUndefined();
  });
});
