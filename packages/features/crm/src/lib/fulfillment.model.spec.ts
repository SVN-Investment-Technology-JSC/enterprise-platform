import { CRM_NO_CAPABILITIES, type DeliveryPlan, type SalesOrderLine } from '@enterprise-platform/contracts-crm';
import {
  canCancelIssue,
  canRequestDelivery,
  canRequestIssueAll,
  canRequestReturn,
  orderCancelPlan,
  deliveryStatusLabel,
  deliveryStatusTone,
  issueAllSummary,
  canTriggerPaymentTerm,
  contractActions,
  warehouseOptions,
  orderActions,
  paymentTermTotals,
  paymentTermTriggerLabels,
  remainingToPlan,
} from './fulfillment.model';

const writer = { ...CRM_NO_CAPABILITIES, canWriteContract: true, canWriteOrder: true };

/** Đợt đã xuất 4 cáp (serial) và 1 lần lắp đặt (dịch vụ). */
function issuedDelivery(extra: Partial<DeliveryPlan> = {}): DeliveryPlan {
  const base = { materialId: 'm', unit: 'Cái', actualCost: 0, serials: [] as string[] };
  return {
    id: 'd1',
    code: 'DH1-01',
    seq: 1,
    plannedDate: '2026-11-20',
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
    lines: [
      { ...base, id: 'dl1', orderLineId: 'l1', lineNo: 1, materialCode: 'CAP', materialName: 'Cáp', materialKind: 'STOCK', plannedQuantity: 4, deliveredQuantity: 4, serials: ['S1', 'S2', 'S3', 'S4'] },
      { ...base, id: 'dl2', orderLineId: 'l2', lineNo: 2, materialCode: 'LD', materialName: 'Lắp đặt', unit: 'Lần', materialKind: 'SERVICE', plannedQuantity: 1, deliveredQuantity: 1 },
    ],
    ...extra,
  };
}

describe('màn hợp đồng, đơn bán', () => {
  it('nút hợp đồng theo trạng thái và quyền', () => {
    expect(contractActions({ status: 'DRAFT' }, writer)).toEqual(['edit', 'confirm', 'cancel']);
    expect(contractActions({ status: 'ACTIVE' }, writer)).toEqual(['complete', 'cancel']);
    expect(contractActions({ status: 'EXPIRED' }, writer)).toEqual(['liquidate']);
    expect(contractActions({ status: 'DRAFT' }, CRM_NO_CAPABILITIES)).toEqual([]);
  });

  it('TC-CON-06: nút ghi nhận nghiệm thu chỉ với đợt nghiệm thu chưa đến hạn, hợp đồng hiệu lực, quyền hợp đồng', () => {
    const term = { condition: 'ACCEPTANCE', status: 'PENDING' } as const;
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, term, writer)).toBe(true);
    expect(canTriggerPaymentTerm({ status: 'COMPLETED' }, term, writer)).toBe(true);
    expect(canTriggerPaymentTerm({ status: 'DRAFT' }, term, writer)).toBe(false);
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, { ...term, status: 'DUE' }, writer)).toBe(false);
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, { ...term, condition: 'SIGN' }, writer)).toBe(false);
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, term, { ...CRM_NO_CAPABILITIES, canWriteReceivable: true })).toBe(false);
  });

  it('T8-08: đợt "khi giao đủ hàng" chưa đến hạn cũng có nút ghi nhận bằng tay, chữ theo điều kiện', () => {
    const term = { condition: 'FULL_DELIVERY', status: 'PENDING' } as const;
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, term, writer)).toBe(true);
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, { ...term, status: 'DUE' }, writer)).toBe(false);
    expect(canTriggerPaymentTerm({ status: 'ACTIVE' }, { ...term, condition: 'DATE' }, writer)).toBe(false);
    expect(paymentTermTriggerLabels(term)).toEqual({ action: 'Ghi nhận giao đủ', dateLabel: 'Ngày giao đủ' });
    expect(paymentTermTriggerLabels({ condition: 'ACCEPTANCE' })).toEqual({ action: 'Ghi nhận nghiệm thu', dateLabel: 'Ngày nghiệm thu' });
  });

  it('TC-ORD-04: ô chọn kho xuất: kho đang hoạt động, giữ kho đang chọn kể cả đã ngừng hay không còn', () => {
    const list = [
      { id: '1', code: 'KHO-1', name: 'Kho Hà Nội', isActive: true },
      { id: '2', code: 'KHO-2', name: 'Kho cũ', isActive: false },
    ];
    expect(warehouseOptions(list, null)).toEqual([{ value: 'KHO-1', label: 'Kho Hà Nội', badge: 'KHO-1' }]);
    expect(warehouseOptions(list, 'KHO-2').map((option) => option.value)).toEqual(['KHO-1', 'KHO-2']);
    expect(warehouseOptions([], 'KHO-9')).toEqual([{ value: 'KHO-9', label: 'KHO-9', badge: 'KHO-9' }]);
  });

  it('nút đơn theo trạng thái; đóng tay chỉ quản lý', () => {
    const line = { id: 'l1' } as SalesOrderLine;
    expect(orderActions({ status: 'DRAFT', lines: [line] }, writer)).toEqual(['edit', 'confirm', 'plan', 'cancel']);
    expect(orderActions({ status: 'DRAFT', lines: [] }, writer)).toEqual(['edit', 'plan', 'cancel']);
    // Đã giao đủ: huỷ được (nhập trả); có đợt đã xuất thì chỉ quản lý thấy nút huỷ.
    expect(orderActions({ status: 'DELIVERED', lines: [line] }, writer)).toEqual(['cancel']);
    expect(orderActions({ status: 'DELIVERED', lines: [line], deliveries: [issuedDelivery()] }, writer)).toEqual([]);
    expect(orderActions({ status: 'DELIVERED', lines: [line], deliveries: [issuedDelivery()] }, { ...writer, canReadAll: true })).toEqual([]);
    expect(orderActions({ status: 'DELIVERED', lines: [line], deliveries: [issuedDelivery()] }, { ...writer, canCancelShippedOrder: true, canCloseOrder: true })).toEqual(['cancel', 'close']);
    expect(orderActions({ status: 'DONE', lines: [line] }, { ...writer, canReadAll: true })).toEqual([]);
    expect(canRequestDelivery({ status: 'CONFIRMED' }, { status: 'PLANNED' })).toBe(true);
    expect(canRequestDelivery({ status: 'DRAFT' }, { status: 'PLANNED' })).toBe(false);
  });

  it('số còn lập đợt: trừ phần đã lập, cộng lại phần của đợt đang sửa', () => {
    const order = {
      lines: [{ id: 'l1', quantity: 10, plannedQuantity: 4 } as SalesOrderLine],
      deliveries: [],
    };
    expect(remainingToPlan(order).get('l1')).toBe(6);
    const editing = { lines: [{ orderLineId: 'l1', plannedQuantity: 4 }] } as unknown as DeliveryPlan;
    expect(remainingToPlan(order, editing).get('l1')).toBe(10);
  });

  it('tổng đợt thanh toán: 30/50/20 khớp, 30/60 lệch', () => {
    expect(paymentTermTotals([{ percent: 30 }, { percent: 50 }, { percent: 20 }], 100_000_000)).toEqual({ percent: 100, amount: 100_000_000, balanced: true });
    expect(paymentTermTotals([{ percent: 30 }, { percent: 60 }], 100_000_000).balanced).toBe(false);
    expect(paymentTermTotals([{ percent: 40 }, { amount: 60_000_000 }], 100_000_000).balanced).toBe(true);
  });
});

describe('yêu cầu xuất kho toàn bộ, huỷ yêu cầu xuất', () => {
  const stock = (id: string, warehouseCode: string | null, quantity: number, plannedQuantity = 0) =>
    ({ id, materialKind: 'STOCK', warehouseCode, quantity, plannedQuantity }) as SalesOrderLine;
  const service = (id: string, quantity: number, plannedQuantity = 0) => ({ id, materialKind: 'SERVICE', quantity, plannedQuantity }) as SalesOrderLine;

  it('tóm tắt theo kho: đợt Kế hoạch có sẵn và phần chưa lập đợt; dịch vụ để cuối', () => {
    const order = {
      warehouseCode: 'KHO-1',
      lines: [stock('a', 'KHO-2', 10, 4), stock('b', null, 3), service('s', 1)],
      deliveries: [
        { status: 'PLANNED', warehouseCode: null, lines: [{ orderLineId: 'a', plannedQuantity: 4 }] },
        { status: 'ISSUED', warehouseCode: 'KHO-2', lines: [{ orderLineId: 'a', plannedQuantity: 9 }] },
      ] as unknown as DeliveryPlan[],
    };
    expect(issueAllSummary(order)).toEqual([
      { warehouseCode: 'KHO-1', service: false, lines: 1, quantity: 3 },
      { warehouseCode: 'KHO-2', service: false, lines: 1, quantity: 10 },
      { warehouseCode: null, service: true, lines: 1, quantity: 1 },
    ]);
    // Đơn không giữ hàng, không kho mặc định: hàng vào một nhóm chưa chọn kho, tách khỏi dịch vụ.
    expect(issueAllSummary({ warehouseCode: null, lines: [stock('a', null, 5), service('s', 1)], deliveries: [] })).toEqual([
      { warehouseCode: null, service: false, lines: 1, quantity: 5 },
      { warehouseCode: null, service: true, lines: 1, quantity: 1 },
    ]);
    expect(canRequestIssueAll({ ...order, status: 'CONFIRMED' })).toBe(true);
    expect(canRequestIssueAll({ ...order, status: 'DRAFT' })).toBe(false);
    const done = { warehouseCode: 'KHO-1', lines: [stock('a', null, 2, 2)], deliveries: [] };
    expect(canRequestIssueAll({ ...done, status: 'DELIVERING' })).toBe(false);
  });

  it('nhãn đợt: Kho huỷ yêu cầu xuất thì "Kho đã huỷ" (vàng); còn lại theo trạng thái', () => {
    const cancel = { at: '2026-11-19T03:00:00Z', documentCode: 'PX1', by: 'INVENTORY' as const, actorId: null, reason: null };
    expect(deliveryStatusLabel({ status: 'PLANNED', lastIssueCancel: cancel })).toBe('Kho đã huỷ');
    expect(deliveryStatusTone({ status: 'PLANNED', lastIssueCancel: cancel })).toBe('warning');
    expect(deliveryStatusLabel({ status: 'PLANNED', lastIssueCancel: { ...cancel, by: 'SALES' } })).toBe('Kế hoạch');
    expect(deliveryStatusLabel({ status: 'REQUESTED', lastIssueCancel: cancel })).toBe('Chờ kho xuất');
    expect(deliveryStatusLabel({ status: 'REVERSED' })).toBe('Đã đảo');
  });

  it('nhãn đợt có nhập trả: Chờ nhập trả, Đã nhập trả (hết), Đã nhập trả một phần, Kho huỷ phiếu nhập trả (đỏ)', () => {
    expect(deliveryStatusLabel({ status: 'ISSUED', returnStatus: 'REQUESTED' })).toBe('Chờ nhập trả');
    expect(deliveryStatusTone({ status: 'ISSUED', returnStatus: 'REQUESTED' })).toBe('warning');
    expect(deliveryStatusLabel({ status: 'REVERSED', returnStatus: 'POSTED' })).toBe('Đã nhập trả');
    expect(deliveryStatusLabel({ status: 'ISSUED', returnStatus: 'POSTED' })).toBe('Đã nhập trả một phần');
    expect(deliveryStatusLabel({ status: 'ISSUED', returnStatus: 'CANCELLED' })).toBe('Kho huỷ phiếu nhập trả');
    expect(deliveryStatusTone({ status: 'ISSUED', returnStatus: 'CANCELLED' })).toBe('danger');
    expect(deliveryStatusLabel({ status: 'ISSUED', returnStatus: null })).toBe('Đã xuất kho');
  });

  it('hộp huỷ đơn: đợt bỏ, yêu cầu xuất huỷ, phiếu nhập trả sẽ tạo, dịch vụ giữ công nợ, bút đảo ước tính, số đã thu', () => {
    const orderLines = [
      { id: 'l1', quantity: 10, lineTotal: 11_000_000 } as SalesOrderLine,
      { id: 'l2', quantity: 1, lineTotal: 500_000 } as SalesOrderLine,
    ];
    const plan = orderCancelPlan({
      contractId: null,
      lines: orderLines,
      receivable: { debited: 4_900_000, collected: 1_000_000, adjusted: 0, outstanding: 3_900_000 },
      deliveries: [
        issuedDelivery(),
        issuedDelivery({ id: 'd2', code: 'DH1-02', status: 'PLANNED', issueDocumentId: null, issueDocumentCode: null, lines: [] }),
        issuedDelivery({ id: 'd3', code: 'DH1-03', status: 'REQUESTED', issueDocumentCode: 'PX003', lines: [] }),
      ],
    });
    expect(plan.needsReturn).toBe(true);
    expect(plan.dropped).toEqual(['DH1-02']);
    expect(plan.cancelledRequests).toEqual([{ deliveryCode: 'DH1-03', documentCode: 'PX003' }]);
    expect(plan.returns).toEqual([
      expect.objectContaining({ deliveryCode: 'DH1-01', issueDocumentCode: 'PX001', materialName: 'Cáp', quantity: 4, serials: ['S1', 'S2', 'S3', 'S4'] }),
    ]);
    expect(plan.keptServices).toEqual([{ materialName: 'Lắp đặt', quantity: 1, unit: 'Lần' }]);
    expect(plan.receivableReversal).toBe(4_400_000);
    expect(plan.collected).toBe(1_000_000);
    expect(orderCancelPlan({ contractId: 'k1', lines: orderLines, deliveries: [] })).toMatchObject({ needsReturn: false, returns: [], underContract: true });
  });

  it('"Yêu cầu nhập trả phần còn lại": đơn đã huỷ, đợt còn hàng, không đang chờ, quản lý', () => {
    const manager = { ...writer, canCancelShippedOrder: true };
    expect(canRequestReturn({ status: 'CANCELLED' }, issuedDelivery({ returnStatus: 'POSTED' }), manager)).toBe(true);
    expect(canRequestReturn({ status: 'CANCELLED' }, issuedDelivery({ returnStatus: 'POSTED' }), writer)).toBe(false);
    expect(canRequestReturn({ status: 'CANCELLED' }, issuedDelivery({ returnStatus: 'REQUESTED' }), manager)).toBe(false);
    expect(canRequestReturn({ status: 'DELIVERED' }, issuedDelivery(), manager)).toBe(false);
  });

  it('huỷ yêu cầu xuất chỉ với đợt đang chờ Kho xuất có chứng từ', () => {
    expect(canCancelIssue({ status: 'DELIVERING' }, { status: 'REQUESTED', issueDocumentId: 'd1' })).toBe(true);
    expect(canCancelIssue({ status: 'DELIVERING' }, { status: 'REQUESTED', issueDocumentId: null })).toBe(false);
    expect(canCancelIssue({ status: 'DELIVERING' }, { status: 'ISSUED', issueDocumentId: 'd1' })).toBe(false);
    expect(canCancelIssue({ status: 'CANCELLED' }, { status: 'REQUESTED', issueDocumentId: 'd1' })).toBe(false);
  });
});
