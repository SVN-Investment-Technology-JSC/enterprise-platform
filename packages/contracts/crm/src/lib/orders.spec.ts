import {
  SALES_ORDER_STATUS_TRANSITIONS,
  canRequestDeliveryReturn,
  deliveriesToReturn,
  deliveryReturnLabel,
  deliveryReturnableQuantity,
  type DeliveryLine,
  type DeliveryPlan,
} from './orders.js';

const stockLine = (delivered: number, extra: Partial<DeliveryLine> = {}): DeliveryLine => ({
  id: 'dl1',
  orderLineId: 'l1',
  lineNo: 1,
  materialId: 'm1',
  materialCode: 'CAP',
  materialName: 'Cáp',
  unit: 'm',
  materialKind: 'STOCK',
  plannedQuantity: 10,
  deliveredQuantity: delivered,
  actualCost: 0,
  serials: [],
  ...extra,
});

const delivery = (extra: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  id: 'd1',
  code: 'DH2600001-01',
  seq: 1,
  plannedDate: '2026-11-01',
  warehouseCode: 'KHO-1',
  address: null,
  note: null,
  status: 'ISSUED',
  issueDocumentId: 'doc-1',
  issueDocumentCode: 'PX001',
  requestedAt: null,
  issuedAt: null,
  late: false,
  returnStatus: null,
  lines: [stockLine(10), stockLine(1, { id: 'dl2', orderLineId: 'l2', materialKind: 'SERVICE' })],
  ...extra,
});

describe('huỷ đơn đã xuất kho: nhập trả', () => {
  it('Đã giao đủ huỷ được, Hoàn tất thì không', () => {
    expect(SALES_ORDER_STATUS_TRANSITIONS.DELIVERED).toContain('CANCELLED');
    expect(SALES_ORDER_STATUS_TRANSITIONS.DONE).toEqual([]);
  });

  it('đợt cần nhập trả: Đã xuất kho, có chứng từ, còn hàng kho ở phía khách, không đang chờ nhập trả', () => {
    expect(deliveryReturnableQuantity(delivery())).toBe(10);
    const order = {
      deliveries: [
        delivery(),
        delivery({ id: 'd2', returnStatus: 'REQUESTED' }),
        delivery({ id: 'd3', returnStatus: 'POSTED', lines: [stockLine(4)] }),
        delivery({ id: 'd4', status: 'REVERSED', returnStatus: 'POSTED', lines: [stockLine(0)] }),
        delivery({ id: 'd5', issueDocumentId: null, lines: [stockLine(1, { materialKind: 'SERVICE' })] }),
        delivery({ id: 'd6', status: 'REQUESTED' }),
      ],
    };
    expect(deliveriesToReturn(order).map((entry) => entry.id)).toEqual(['d1', 'd3']);
  });

  it('yêu cầu nhập trả lại chỉ cho đơn đã huỷ', () => {
    expect(canRequestDeliveryReturn({ status: 'CANCELLED' }, delivery({ returnStatus: 'CANCELLED' }))).toBe(true);
    expect(canRequestDeliveryReturn({ status: 'DELIVERED' }, delivery())).toBe(false);
    expect(canRequestDeliveryReturn({ status: 'CANCELLED' }, delivery({ returnStatus: 'REQUESTED' }))).toBe(false);
  });

  it('nhãn: chờ nhập trả, đã nhập trả (hết), đã nhập trả một phần, Kho huỷ phiếu; chưa yêu cầu thì không có', () => {
    expect(deliveryReturnLabel(delivery())).toBeNull();
    expect(deliveryReturnLabel(delivery({ returnStatus: 'REQUESTED' }))).toBe('Chờ nhập trả');
    expect(deliveryReturnLabel(delivery({ status: 'REVERSED', returnStatus: 'POSTED' }))).toBe('Đã nhập trả');
    expect(deliveryReturnLabel(delivery({ returnStatus: 'POSTED' }))).toBe('Đã nhập trả một phần');
    expect(deliveryReturnLabel(delivery({ returnStatus: 'CANCELLED' }))).toBe('Kho huỷ phiếu nhập trả');
  });
});
