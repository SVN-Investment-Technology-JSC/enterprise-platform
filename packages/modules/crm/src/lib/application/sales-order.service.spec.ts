import { everythingScopes } from './data-scope.js';
import { CRM_NO_CAPABILITIES, type ContractDetail, type SalesOrderDetail, type SalesOrderLine } from '@enterprise-platform/contracts-crm';
import { CrmError } from '../domain/crm.error.js';
import type { CrmActor } from './crm-actor.js';
import type { CreditLimitCheck, InventoryClient } from './fulfillment.port.js';
import type { PricingStore } from './pricing-store.port.js';
import { QuoteConversionService } from './quote-conversion.service.js';
import type { SalesOrderStore } from './sales-order-store.port.js';
import { SalesOrderService } from './sales-order.service.js';

const TENANT = 't1';
const CAP = '11111111-1111-4111-8111-111111111111';
const BT = '22222222-2222-4222-8222-222222222222';
const ORDER = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';
const CONTRACT = '66666666-6666-4666-8666-666666666666';
const DELIVERY = '77777777-7777-4777-8777-777777777777';
/** Bảng giá Cáp 1.000.000; bảng thứ hai Cáp 1.100.000; bảng đã tắt. */
const PL = 'a0000000-0000-4000-8000-000000000001';
const PL2 = 'a0000000-0000-4000-8000-000000000002';
const PL_OFF = 'a0000000-0000-4000-8000-000000000003';
const PRICE_LISTS = [
  { id: PL, code: 'BG', name: 'Bảng giá', status: 'ACTIVE' as const, price: 1_000_000 },
  { id: PL2, code: 'BG-110', name: 'Bảng giá 110%', status: 'ACTIVE' as const, price: 1_100_000 },
  { id: PL_OFF, code: 'BG-TAT', name: 'Bảng giá đã tắt', status: 'INACTIVE' as const, price: 900_000 },
].map((list) => ({
  id: list.id,
  code: list.code,
  name: list.name,
  listType: 'DERIVED' as const,
  status: list.status,
  validFrom: '2026-01-01',
  validTo: null,
  items: [{ materialId: CAP, unit: 'Cái', price: list.price, vatRate: 10 }],
}));

const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({
  ...CRM_NO_CAPABILITIES,
  tenantId: TENANT,
  userId: USER,
  displayName: 'Nhân viên',
  canWriteOrder: true,
  ...extra,
});

function line(id: string, materialId: string, code: string, kind: string, quantity: number, extra: Partial<SalesOrderLine> = {}): SalesOrderLine {
  return {
    id,
    lineNo: id === 'l1' ? 1 : 2,
    materialId,
    materialCode: code,
    materialName: code,
    unit: 'Cái',
    materialKind: kind,
    category: null,
    quantity,
    listPrice: 1,
    priceSource: 'STANDARD_LIST',
    priceReferenceCode: null,
    appliedPolicies: [],
    discountPercent: 0,
    overridden: false,
    overrideUnitPrice: null,
    overrideDiscountPercent: null,
    overrideVatRate: null,
    unitPrice: 1,
    grossAmount: 1,
    discountAmount: 0,
    vatRate: 10,
    lineAmount: 1,
    vatAmount: 0,
    lineTotal: 1,
    estUnitCost: null,
    reservedQuantity: 0,
    plannedQuantity: 0,
    deliveredQuantity: 0,
    actualCost: 0,
    serials: [],
    reservationId: null,
    reservationCode: null,
    reservationStatus: null,
    reservationSource: null,
    ...extra,
  };
}

function order(extra: Partial<SalesOrderDetail> = {}): SalesOrderDetail {
  return {
    id: ORDER,
    code: 'DH2600001',
    source: 'DIRECT',
    customerId: CUSTOMER,
    customerCode: 'KH1',
    customerName: 'Khách A',
    contractId: null,
    contractCode: null,
    quoteId: null,
    quoteCode: null,
    status: 'DRAFT',
    orderDate: '2026-10-27',
    expectedDeliveryDate: null,
    totalAmount: 11_000_000,
    ownerUserId: USER,
    late: false,
    updatedAt: '',
    warehouseCode: 'KHO-1',
    deliveryAddress: null,
    note: null,
    infoNote: null,
    infoNotedBy: null,
    infoNotedAt: null,
    priceDate: null,
    priceListId: PL,
    priceListCode: 'BG',
    priceListName: 'Bảng giá',
    priceListStatus: 'ACTIVE',
    shipping: { amount: 0, vatRate: 10 },
    totals: { grossAmount: 0, discountAmount: 0, netAmount: 0, shippingAmount: 0, vatAmount: 0, totalAmount: 11_000_000 },
    revision: 5,
    lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10), line('l2', BT, 'QA-KHO-BT', 'SERVICE', 1)],
    deliveries: [],
    reservationExpiresAt: null,
    cancelReason: null,
    closeReason: null,
    history: [],
    createdAt: '',
    ...extra,
  };
}

/** Kho giả: mọi mặt hàng còn, trừ các id trong `gone` (đã xoá); `down` là Kho không trả lời. */
interface FakeKho {
  gone?: readonly string[];
  /** Mã còn ở Kho dưới id khác (mặt hàng tạo lại). */
  recreatedCodes?: readonly string[];
  down?: boolean;
  /** Cấu hình cho xác nhận đơn khi tồn không đủ. */
  allowShortage?: boolean;
}

function setup(detail = order(), contract?: ContractDetail, kho: FakeKho = {}) {
  const store: jest.Mocked<SalesOrderStore> = {
    listOrders: jest.fn(),
    getOrder: jest.fn().mockResolvedValue(detail),
    createOrder: jest.fn().mockResolvedValue(ORDER),
    updateDraft: jest.fn(),
    saveInfoNote: jest.fn().mockResolvedValue(undefined),
    confirm: jest.fn().mockResolvedValue(undefined),
    transition: jest.fn().mockResolvedValue(undefined),
    cancel: jest.fn().mockResolvedValue(undefined),
    reserveAttempt: jest.fn().mockResolvedValue(1),
    bumpReserveAttempt: jest.fn().mockResolvedValue(undefined),
    contractReservationUsage: jest.fn().mockResolvedValue(new Map()),
    contractOrderedQuantities: jest.fn().mockResolvedValue(new Map()),
    saveDelivery: jest.fn().mockResolvedValue(DELIVERY),
    cancelDelivery: jest.fn(),
    markDeliveryRequested: jest.fn().mockResolvedValue(undefined),
    applyIssuePlan: jest.fn(),
    issueAttempts: jest.fn().mockResolvedValue(new Map()),
    revertIssueRequest: jest.fn().mockResolvedValue(true),
    requestDeliveryReturn: jest.fn().mockResolvedValue(undefined),
    notifyLateDeliveries: jest.fn(),
  };
  const inventory: jest.Mocked<InventoryClient> = {
    reserve: jest.fn().mockResolvedValue({ reservationId: 'r-id', reservationCode: 'GH001', status: 'RESERVED', expiresAt: '2026-11-03T16:59:59.000Z' }),
    release: jest.fn().mockResolvedValue(undefined),
    createIssueRequest: jest.fn().mockResolvedValue({ documentId: 'doc-1', documentCode: 'PX001', status: 'DRAFT' }),
    cancelIssueRequest: jest.fn().mockResolvedValue({ documentId: 'doc-1', documentCode: 'PX001', status: 'CANCELLED' }),
    createIssueReturn: jest.fn().mockResolvedValue({ documentId: 'ret-1', documentCode: 'PN001', status: 'DRAFT' }),
    issueRequestStatuses: jest.fn().mockResolvedValue([]),
    createMaterialProposal: jest.fn().mockResolvedValue({ code: 'DXVT-000001' }),
    cancelMaterialProposals: jest.fn().mockResolvedValue(undefined),
  };
  const credit: jest.Mocked<CreditLimitCheck> = { evaluate: jest.fn().mockResolvedValue({ outcome: 'ALLOW' }) };
  const pricing: PricingStore = {
    discountCapPercent: async () => 50,
    saveDiscountCapPercent: async () => undefined,
    priceListsForPricing: jest.fn(async (_t: string, _d: string, priceListId: string | null) => PRICE_LISTS.filter((list) => list.id === priceListId)),
    priceListRef: jest.fn(async (_t: string, id: string) => {
      const list = PRICE_LISTS.find((entry) => entry.id === id);
      return list && { id: list.id, code: list.code, name: list.name, listType: list.listType, status: list.status, validFrom: list.validFrom, validTo: list.validTo };
    }),
    policiesForPricing: async () => [],
    pricedMaterials: async () => [],
    contractPricesForPricing: jest.fn(async (_t, _d, _c, _m, contractId?: string | null) =>
      contractId ? [{ contractId, contractCode: 'HD1', materialId: CAP, unit: 'Cái', price: 900_000, vatRate: 10, validFrom: '2026-01-01', validTo: null }] : [],
    ),
  };
  const dispatcher = { dispatch: jest.fn().mockResolvedValue(0) };
  const service = new SalesOrderService(
    store,
    { getContract: jest.fn().mockResolvedValue(contract) },
    { getCustomer: jest.fn().mockResolvedValue({ id: CUSTOMER, groupId: null }) },
    pricing,
    {
      materials: jest.fn(async (_t: string, ids: readonly string[]) => {
        if (kho.down) throw new CrmError('INVENTORY_UNAVAILABLE', 'Không kết nối được Kho.', 503);
        return new Map(
          ids
            .filter((id) => !(kho.gone ?? []).includes(id))
            .map((id) => [
              id,
              id === CAP
                ? { id: CAP, code: 'QA-KHO-CAP', name: 'Cáp', unit: 'Cái', category: null, kind: 'STOCK', avgCost: 800_000 }
                : { id, code: id.slice(0, 8), name: id.slice(0, 8), unit: 'Cái', category: null, kind: 'STOCK' },
            ]),
        );
      }),
      materialsByCode: async (_t: string, codes: readonly string[]) =>
        new Map(
          codes
            .filter((code) => (kho.recreatedCodes ?? []).includes(code))
            .map((code) => [code.toUpperCase(), { id: 'new-id', code, name: code, unit: 'Cái', category: null, kind: 'STOCK' }]),
        ),
      search: async () => [],
    },
    everythingScopes(),
    inventory,
    { reservationHoldDays: async () => 7, contractExpiringDays: async () => 30, allowShortageConfirm: async () => kho.allowShortage === true, save: jest.fn() },
    credit,
    dispatcher,
    () => new Date('2026-10-27T03:00:00Z'),
  );
  return { store, inventory, credit, dispatcher, service, pricing };
}

describe('SalesOrderService: xác nhận đơn không giữ hàng (Q-01, Q-04)', () => {
  it('xác nhận không gọi giữ hàng ở Kho: ghi Đã xác nhận không kèm phần giữ, kể cả khi thiếu tồn', async () => {
    const { store, inventory, service } = setup();
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(inventory.reserve).not.toHaveBeenCalled();
    expect(inventory.createMaterialProposal).not.toHaveBeenCalled();
    expect(store.confirm).toHaveBeenCalledWith(TENANT, ORDER, 5, 'DRAFT', { expiresAt: null, lines: [] }, USER);
  });

  it('không cần kho mặc định, không cần kho theo dòng để xác nhận', async () => {
    const { store, service } = setup(order({ warehouseCode: null }));
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(store.confirm).toHaveBeenCalled();
  });

  describe('tự sinh phiếu yêu cầu xuất', () => {
    const MUC = '33333333-3333-4333-8333-333333333333';
    const delivery = (id: string, code: string, entries: [string, string, string, number][]): SalesOrderDetail['deliveries'][number] => ({
      id,
      code,
      seq: 1,
      plannedDate: '2026-10-27',
      warehouseCode: null,
      address: null,
      note: null,
      status: 'PLANNED',
      issueDocumentId: null,
      issueDocumentCode: null,
      requestedAt: null,
      issuedAt: null,
      late: false,
      lines: entries.map(([orderLineId, materialId, materialCode, plannedQuantity]) => ({
        id: `${id}-${orderLineId}`,
        orderLineId,
        lineNo: 1,
        materialId,
        materialCode,
        materialName: '',
        unit: 'Cái',
        materialKind: 'STOCK',
        plannedQuantity,
        deliveredQuantity: 0,
        actualCost: 0,
        serials: [],
      })),
    });
    const stockLines = () => [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10), line('l2', BT, 'QA-KHO-BT', 'SERVICE', 1)];

    it('xác nhận xong gửi Kho một phiếu cho phần hàng kho, không kèm kho, không dòng dịch vụ', async () => {
      const draft = order({ warehouseCode: null, lines: stockLines() });
      const confirmed = order({ warehouseCode: null, lines: stockLines(), status: 'CONFIRMED', revision: 6 });
      const afterPlan = { ...confirmed, deliveries: [delivery('n1', 'DH2600001-01', [['l1', CAP, 'QA-KHO-CAP', 10]])] };
      const { store, inventory, service } = setup(draft);
      store.getOrder.mockResolvedValueOnce(draft).mockResolvedValueOnce(confirmed).mockResolvedValue(afterPlan);
      store.applyIssuePlan.mockResolvedValue(['n1']);
      await service.confirm(actor(), ORDER, { revision: 5 });
      expect(store.applyIssuePlan).toHaveBeenCalledWith(
        TENANT,
        ORDER,
        6,
        [expect.objectContaining({ deliveryId: null, warehouseCode: null, lines: [{ orderLineId: 'l1', quantity: 10 }, { orderLineId: 'l2', quantity: 1 }] })],
        USER,
      );
      expect(inventory.createIssueRequest).toHaveBeenCalledTimes(1);
      const sent = inventory.createIssueRequest.mock.calls[0][1];
      expect(sent).not.toHaveProperty('warehouseCode');
      expect(sent.lines).toEqual([{ materialCode: 'QA-KHO-CAP', quantity: 10 }]);
      expect(store.markDeliveryRequested).toHaveBeenCalled();
    });

    it('Kho không nhận phiếu: đơn vẫn Đã xác nhận, không báo lỗi', async () => {
      const draft = order({ warehouseCode: null, lines: stockLines() });
      const confirmed = order({ warehouseCode: null, lines: stockLines(), status: 'CONFIRMED', revision: 6 });
      const afterPlan = { ...confirmed, deliveries: [delivery('n1', 'DH2600001-01', [['l1', CAP, 'QA-KHO-CAP', 10]])] };
      const { store, inventory, service } = setup(draft);
      store.getOrder.mockResolvedValueOnce(draft).mockResolvedValueOnce(confirmed).mockResolvedValue(afterPlan);
      store.applyIssuePlan.mockResolvedValue(['n1']);
      inventory.createIssueRequest.mockRejectedValue(new CrmError('INVENTORY_UNAVAILABLE', 'Kho không trả lời', 503));
      await expect(service.confirm(actor(), ORDER, { revision: 5 })).resolves.toBeDefined();
      expect(store.confirm).toHaveBeenCalled();
      expect(store.markDeliveryRequested).not.toHaveBeenCalled();
    });

    it('đơn chỉ có dịch vụ: không sinh phiếu xuất', async () => {
      const onlyService = order({ lines: [line('l2', BT, 'QA-KHO-BT', 'SERVICE', 1)] });
      const { store, inventory, service } = setup(onlyService);
      await service.confirm(actor(), ORDER, { revision: 5 });
      expect(store.applyIssuePlan).not.toHaveBeenCalled();
      expect(inventory.createIssueRequest).not.toHaveBeenCalled();
    });

    it('nhiều dòng hàng: vẫn một đợt, một phiếu, không tách theo kho', async () => {
      const lines = [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10), { ...line('l3', MUC, 'QA-KHO-MUC', 'STOCK', 3), lineNo: 3 }];
      const draft = order({ warehouseCode: null, lines });
      const confirmed = order({ warehouseCode: null, lines, status: 'CONFIRMED', revision: 6 });
      const afterPlan = {
        ...confirmed,
        deliveries: [delivery('n1', 'DH2600001-01', [['l1', CAP, 'QA-KHO-CAP', 10], ['l3', MUC, 'QA-KHO-MUC', 3]])],
      };
      const { store, inventory, service } = setup(draft);
      store.getOrder.mockResolvedValueOnce(draft).mockResolvedValueOnce(confirmed).mockResolvedValue(afterPlan);
      store.applyIssuePlan.mockResolvedValue(['n1']);
      await service.confirm(actor(), ORDER, { revision: 5 });
      expect(store.applyIssuePlan.mock.calls[0][3]).toHaveLength(1);
      expect(inventory.createIssueRequest).toHaveBeenCalledTimes(1);
      expect(inventory.createIssueRequest.mock.calls[0][1].lines).toHaveLength(2);
    });
  });

  it('điểm mở rộng hạn mức (T5-10): chặn thì 409; cần duyệt thì sang Chờ duyệt hạn mức, chưa sinh phiếu xuất', async () => {
    const blocked = setup();
    blocked.credit.evaluate.mockResolvedValue({ outcome: 'BLOCK', message: 'Vượt hạn mức công nợ.' });
    await expect(blocked.service.confirm(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED' });
    const approval = setup();
    approval.credit.evaluate.mockResolvedValue({ outcome: 'APPROVAL', message: 'Cần duyệt.' });
    await approval.service.confirm(actor(), ORDER, { revision: 5 });
    expect(approval.store.transition).toHaveBeenCalledWith(TENANT, ORDER, 5, expect.objectContaining({ to: 'CREDIT_PENDING' }), USER);
    expect(approval.inventory.createIssueRequest).not.toHaveBeenCalled();
    expect(approval.store.applyIssuePlan).not.toHaveBeenCalled();
  });

  it('hợp đồng mới không giữ hàng: đơn từ hợp đồng xác nhận không giữ hàng như đơn trực tiếp', async () => {
    const contract = {
      id: CONTRACT,
      code: 'HD1',
      status: 'ACTIVE',
      validFrom: '2026-01-01',
      validTo: null,
      warehouseCode: null,
      reservation: null,
      lines: [{ materialId: CAP, materialKind: 'STOCK', quantity: null, warehouseCode: null }],
    } as unknown as ContractDetail;
    const { store, inventory, service } = setup(order({ contractId: CONTRACT, source: 'CONTRACT' }), contract);
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(store.contractReservationUsage).not.toHaveBeenCalled();
    expect(inventory.reserve).not.toHaveBeenCalled();
    expect(store.confirm.mock.calls[0][4].lines).toEqual([]);
  });

  it('hợp đồng cũ đang giữ đủ ở cùng kho: đơn dùng phần giữ của hợp đồng (Q-13); phần còn lại không đủ thì không giữ gì', async () => {
    const contract = {
      id: CONTRACT,
      code: 'HD1',
      status: 'ACTIVE',
      validFrom: '2026-01-01',
      validTo: null,
      warehouseCode: 'KHO-1',
      reservation: { reservationId: 'rc', reservationCode: 'GHK', status: 'HELD', expiresAt: null },
      lines: [{ materialId: CAP, unit: 'Cái', materialKind: 'STOCK', quantity: 15 }],
    } as unknown as ContractDetail;
    const { store, inventory, service } = setup(order({ contractId: CONTRACT, source: 'CONTRACT' }), contract);
    store.contractReservationUsage.mockResolvedValue(new Map([[CAP, 5]]));
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(store.confirm.mock.calls[0][4].lines).toEqual([{ lineId: 'l1', reservationId: 'rc', reservationCode: 'GHK', source: 'CONTRACT', quantity: 10 }]);
    store.contractReservationUsage.mockResolvedValue(new Map([[CAP, 6]]));
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(store.confirm.mock.calls[1][4].lines).toEqual([]);
    expect(inventory.reserve).not.toHaveBeenCalled();
  });

  it('TC-UAT-01 bước 10: đơn chuyển từ báo giá chưa có kho lấy kho của hợp đồng rồi dùng phần giữ của hợp đồng', async () => {
    const contract = {
      id: CONTRACT,
      code: 'HD1',
      status: 'ACTIVE',
      validFrom: '2026-01-01',
      validTo: null,
      warehouseCode: 'KHO-1',
      reservation: { reservationId: 'rc', reservationCode: 'GHK', status: 'HELD', expiresAt: null },
      lines: [{ materialId: CAP, unit: 'Cái', materialKind: 'STOCK', quantity: 10 }],
    } as unknown as ContractDetail;
    const draft = order({ contractId: CONTRACT, source: 'QUOTE', warehouseCode: null });
    const { store, inventory, service } = setup(draft, contract);
    store.getOrder.mockResolvedValueOnce(draft).mockResolvedValueOnce({ ...draft, warehouseCode: 'KHO-1', revision: 6 });
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(store.updateDraft).toHaveBeenCalledWith(TENANT, ORDER, 5, expect.objectContaining({ warehouseCode: 'KHO-1' }), undefined, USER);
    expect(inventory.reserve).not.toHaveBeenCalled();
    expect(store.confirm).toHaveBeenCalledWith(TENANT, ORDER, 6, 'DRAFT', expect.objectContaining({
      lines: [{ lineId: 'l1', reservationId: 'rc', reservationCode: 'GHK', source: 'CONTRACT', quantity: 10 }],
    }), USER);
  });

  it('TC-CON-03: đơn từ hợp đồng hết hạn bị chặn', async () => {
    const contract = { id: CONTRACT, code: 'HD1', status: 'EXPIRED', validFrom: '2026-01-01', validTo: '2026-06-30' } as unknown as ContractDetail;
    const { service } = setup(order(), contract);
    await expect(service.create(actor(), { contractId: CONTRACT })).rejects.toMatchObject({ statusCode: 409, message: 'Hợp đồng đã hết hiệu lực.' });
  });

  it('TC-CON-02: đơn từ hợp đồng khung tính giá khung (nguồn Hợp đồng)', async () => {
    const contract = { id: CONTRACT, code: 'HD1', status: 'ACTIVE', validFrom: '2026-01-01', validTo: null, customerId: CUSTOMER, ownerUserId: USER, warehouseCode: null } as unknown as ContractDetail;
    const { store, service } = setup(order(), contract);
    await service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 2 }] });
    const record = store.createOrder.mock.calls[0][1];
    expect(record).toMatchObject({ source: 'CONTRACT', contractId: CONTRACT, customerId: CUSTOMER, priceListId: PL });
    expect(record.lines[0]).toMatchObject({ priceSource: 'CONTRACT', listPrice: 900_000, unitPrice: 900_000, lineAmount: 1_800_000, estUnitCost: 800_000 });
  });

  it('không có quyền đơn bán: 403', async () => {
    const { service } = setup();
    await expect(service.confirm(actor({ canWriteOrder: false }), ORDER, { revision: 5 })).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('SalesOrderService: ghi chú thông tin đơn hàng (P2F-03)', () => {
  it('TC-CARE-08: cắt khoảng trắng, rỗng là xoá, gửi revision và người ghi cho store; sửa được khi đã xác nhận', async () => {
    const { store, service } = setup(order({ status: 'CONFIRMED' }));
    await service.saveInfoNote(actor(), ORDER, { revision: 5, infoNote: '  Giao giờ hành chính  ' });
    expect(store.saveInfoNote).toHaveBeenCalledWith(TENANT, ORDER, 5, 'Giao giờ hành chính', USER);
    await service.saveInfoNote(actor(), ORDER, { revision: 5, infoNote: ' ' });
    expect(store.saveInfoNote).toHaveBeenLastCalledWith(TENANT, ORDER, 5, null, USER);
  });

  it('không quyền đơn bán 403; quá 4000 ký tự 400; đơn huỷ 409; thiếu revision báo lỗi', async () => {
    const { store, service } = setup();
    await expect(service.saveInfoNote(actor({ canWriteOrder: false }), ORDER, { revision: 5, infoNote: 'x' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.saveInfoNote(actor(), ORDER, { revision: 5, infoNote: 'x'.repeat(4001) })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.saveInfoNote(actor(), ORDER, { infoNote: 'x' } as never)).rejects.toBeInstanceOf(CrmError);
    const cancelled = setup(order({ status: 'CANCELLED' }));
    await expect(cancelled.service.saveInfoNote(actor(), ORDER, { revision: 5, infoNote: 'x' })).rejects.toMatchObject({ statusCode: 409 });
    expect(store.saveInfoNote).not.toHaveBeenCalled();
    expect(cancelled.store.saveInfoNote).not.toHaveBeenCalled();
  });
});

describe('SalesOrderService: huỷ, đóng, đợt giao, yêu cầu xuất', () => {
  it('huỷ cần lý do; huỷ xong gửi ngay lệnh nhả giữ hàng', async () => {
    const { store, dispatcher, service } = setup(order({ status: 'PARTIAL' }));
    await expect(service.cancel(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await service.cancel(actor(), ORDER, { revision: 5, reason: 'Khách đổi ý' });
    expect(store.cancel).toHaveBeenCalledWith(TENANT, ORDER, 5, 'PARTIAL', 'Khách đổi ý', USER);
    expect(dispatcher.dispatch).toHaveBeenCalledWith(TENANT);
  });

  it('hoàn tất không huỷ được; đóng tay cần quản lý và lý do', async () => {
    const done = setup(order({ status: 'DONE' }));
    await expect(done.service.cancel(actor({ canCancelShippedOrder: true }), ORDER, { revision: 5, reason: 'x', confirmReturn: true })).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORDER_NOT_CANCELLABLE',
    });
    const delivered = setup(order({ status: 'DELIVERED' }));
    await expect(delivered.service.close(actor(), ORDER, { revision: 5, reason: 'Xoá nợ' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(delivered.service.close(actor({ canReadAll: true }), ORDER, { revision: 5, reason: 'x' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(delivered.service.close(actor({ canCloseOrder: true }), ORDER, { revision: 5 })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await delivered.service.close(actor({ canCloseOrder: true }), ORDER, { revision: 5, reason: 'Xoá nợ bằng điều chỉnh' });
    expect(delivered.store.transition).toHaveBeenCalledWith(TENANT, ORDER, 5, expect.objectContaining({ to: 'DONE', action: 'close' }), USER);
  });

  describe('huỷ đơn đã xuất kho (nhập trả)', () => {
    const issuedDelivery = (extra: Partial<SalesOrderDetail['deliveries'][number]> = {}): SalesOrderDetail['deliveries'][number] => ({
      id: DELIVERY,
      code: 'DH2600001-01',
      seq: 1,
      plannedDate: '2026-10-28',
      warehouseCode: 'KHO-1',
      address: null,
      note: null,
      status: 'ISSUED',
      issueDocumentId: 'doc-1',
      issueDocumentCode: 'PX001',
      requestedAt: null,
      issuedAt: '2026-10-28T02:00:00.000Z',
      late: false,
      returnStatus: null,
      lines: [
        {
          id: 'dl1',
          orderLineId: 'l1',
          lineNo: 1,
          materialId: CAP,
          materialCode: 'QA-KHO-CAP',
          materialName: 'Cáp',
          unit: 'Cái',
          materialKind: 'STOCK',
          plannedQuantity: 10,
          deliveredQuantity: 10,
          actualCost: 100,
          serials: [],
        },
      ],
      ...extra,
    });
    const deliveredOrder = (delivery = issuedDelivery()) => order({ status: 'DELIVERED', deliveries: [delivery] });

    it('đơn Đã giao đủ huỷ được: quản lý kinh doanh, có xác nhận nhập trả', async () => {
      const { store, dispatcher, service } = setup(deliveredOrder());
      await service.cancel(actor({ canCancelShippedOrder: true }), ORDER, { revision: 5, reason: 'Khách trả hàng', confirmReturn: true });
      expect(store.cancel).toHaveBeenCalledWith(TENANT, ORDER, 5, 'DELIVERED', 'Khách trả hàng', USER);
      expect(dispatcher.dispatch).toHaveBeenCalledWith(TENANT);
    });

    it('có đợt đã xuất: người ghi đơn thường bị chặn 403; quản lý chưa xác nhận thì 409 RETURN_CONFIRMATION_REQUIRED', async () => {
      const { store, service } = setup(order({ status: 'PARTIAL', deliveries: [issuedDelivery()] }));
      await expect(service.cancel(actor(), ORDER, { revision: 5, reason: 'x', confirmReturn: true })).rejects.toMatchObject({ statusCode: 403 });
      await expect(service.cancel(actor({ canCancelShippedOrder: true }), ORDER, { revision: 5, reason: 'x' })).rejects.toMatchObject({
        statusCode: 409,
        code: 'RETURN_CONFIRMATION_REQUIRED',
        details: { deliveries: ['DH2600001-01'] },
      });
      expect(store.cancel).not.toHaveBeenCalled();
    });

    it('đợt đã xuất mà hàng đã trả hết, đang chờ nhập trả, hoặc chỉ có dịch vụ: người ghi đơn huỷ như cũ, không cần xác nhận', async () => {
      const returnedAll = issuedDelivery({ status: 'REVERSED', returnStatus: 'POSTED' });
      const waiting = issuedDelivery({ id: 'd2', returnStatus: 'REQUESTED' });
      const service = issuedDelivery({
        id: 'd3',
        issueDocumentId: null,
        lines: [{ ...issuedDelivery().lines[0], orderLineId: 'l2', materialKind: 'SERVICE', deliveredQuantity: 1 }],
      });
      const { store, service: sales } = setup(order({ status: 'PARTIAL', deliveries: [returnedAll, waiting, service] }));
      await sales.cancel(actor(), ORDER, { revision: 5, reason: 'Khách đổi ý' });
      expect(store.cancel).toHaveBeenCalled();
    });

    it('yêu cầu nhập trả lại: chỉ quản lý, đơn đã huỷ, đợt còn hàng và không đang chờ nhập trả', async () => {
      const cancelled = (delivery = issuedDelivery({ returnStatus: 'CANCELLED' })) => order({ status: 'CANCELLED', deliveries: [delivery] });
      const ok = setup(cancelled());
      await expect(ok.service.requestDeliveryReturn(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ statusCode: 403 });
      await ok.service.requestDeliveryReturn(actor({ canCancelShippedOrder: true }), ORDER, DELIVERY, { revision: 5, reason: 'Khách đồng ý trả' });
      expect(ok.store.requestDeliveryReturn).toHaveBeenCalledWith(TENANT, ORDER, 5, DELIVERY, { reason: 'Khách đồng ý trả', actorId: USER });
      expect(ok.dispatcher.dispatch).toHaveBeenCalledWith(TENANT);

      const waiting = setup(cancelled(issuedDelivery({ returnStatus: 'REQUESTED' })));
      await expect(waiting.service.requestDeliveryReturn(actor({ canCancelShippedOrder: true }), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({
        code: 'RETURN_NOT_REQUESTABLE',
      });
      const live = setup(deliveredOrder());
      await expect(live.service.requestDeliveryReturn(actor({ canCancelShippedOrder: true }), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({
        code: 'RETURN_NOT_REQUESTABLE',
      });
      await expect(ok.service.requestDeliveryReturn(actor({ canCancelShippedOrder: true }), ORDER, 'khac', { revision: 5 })).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  it('TC-ORD-05: tổng các đợt vượt số lượng đơn trả 400', async () => {
    const existing = order({
      deliveries: [
        {
          id: DELIVERY, code: 'DH-01', seq: 1, plannedDate: '2026-11-01', warehouseCode: 'KHO-1', address: null, note: null, status: 'PLANNED',
          issueDocumentId: null, issueDocumentCode: null, requestedAt: null, issuedAt: null, late: false,
          lines: [{ id: 'dl1', orderLineId: 'l1', lineNo: 1, materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: '', unit: 'Cái', materialKind: 'STOCK', plannedQuantity: 4, deliveredQuantity: 0, actualCost: 0, serials: [] }],
        },
      ],
    });
    const { store, service } = setup(existing);
    await expect(
      service.saveDelivery(actor(), ORDER, null, { revision: 5, plannedDate: '2026-11-05', lines: [{ orderLineId: 'l1', quantity: 7 }] }),
    ).rejects.toMatchObject({ statusCode: 400, message: 'Tổng số lượng các đợt vượt số lượng đơn.' });
    await service.saveDelivery(actor(), ORDER, null, { revision: 5, plannedDate: '2026-11-05', address: 'Kho khách B', lines: [{ orderLineId: 'l1', quantity: 6 }] });
    expect(store.saveDelivery).toHaveBeenCalledWith(TENANT, ORDER, 5, null, expect.objectContaining({ warehouseCode: 'KHO-1', address: 'Kho khách B', lines: [{ orderLineId: 'l1', quantity: 6 }] }), USER);
  });

  it('TC-ORD-06/10: yêu cầu xuất chỉ gửi dòng hàng tồn kho, khoá crm-delivery:<id>, trừ vào phần đã giữ', async () => {
    const withDelivery = order({
      status: 'CONFIRMED',
      lines: [
        line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10, { reservationId: 'r-id', reservationCode: 'GH001', reservationStatus: 'HELD', reservedQuantity: 10 }),
        line('l2', BT, 'QA-KHO-BT', 'SERVICE', 1),
      ],
      deliveries: [
        {
          id: DELIVERY, code: 'DH-01', seq: 1, plannedDate: '2026-11-01', warehouseCode: 'KHO-1', address: null, note: null, status: 'PLANNED',
          issueDocumentId: null, issueDocumentCode: null, requestedAt: null, issuedAt: null, late: false,
          lines: [
            { id: 'dl1', orderLineId: 'l1', lineNo: 1, materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: '', unit: 'Cái', materialKind: 'STOCK', plannedQuantity: 4, deliveredQuantity: 0, actualCost: 0, serials: [] },
            { id: 'dl2', orderLineId: 'l2', lineNo: 2, materialId: BT, materialCode: 'QA-KHO-BT', materialName: '', unit: 'Gói', materialKind: 'SERVICE', plannedQuantity: 1, deliveredQuantity: 0, actualCost: 0, serials: [] },
          ],
        },
      ],
    });
    const { store, inventory, service } = setup(withDelivery);
    await service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 });
    expect(inventory.createIssueRequest).toHaveBeenCalledWith(TENANT, expect.objectContaining({
      idempotencyKey: `crm-delivery:${DELIVERY}`,
      sourceType: 'crm_delivery',
      sourceId: DELIVERY,
      warehouseCode: 'KHO-1',
      lines: [{ materialCode: 'QA-KHO-CAP', quantity: 4, reservationId: 'r-id' }],
    }));
    expect(store.markDeliveryRequested).toHaveBeenCalledWith(TENANT, ORDER, 5, DELIVERY, { documentId: 'doc-1', documentCode: 'PX001' }, USER);
  });

  it('đơn chưa xác nhận không yêu cầu xuất được', async () => {
    const { service } = setup();
    await expect(service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ code: 'ORDER_NOT_CONFIRMED' });
  });

  it('đơn từ báo giá không đổi dòng, giá', async () => {
    const { service } = setup(order({ source: 'QUOTE' }));
    await expect(service.update(actor(), ORDER, { revision: 5, lines: [] })).rejects.toMatchObject({ code: 'ORDER_LINES_LOCKED' });
  });
});

describe('SalesOrderService: bảng giá của đơn (A7)', () => {
  const contract = {
    id: CONTRACT,
    code: 'HD1',
    status: 'ACTIVE',
    validFrom: '2026-01-01',
    validTo: null,
    customerId: CUSTOMER,
    ownerUserId: USER,
    warehouseCode: null,
  } as unknown as ContractDetail;

  it('A7.1: đơn trực tiếp có dòng, không có bảng giá: PRICE_LIST_REQUIRED, không ghi', async () => {
    const { store, service } = setup();
    await expect(service.create(actor(), { customerId: CUSTOMER, lines: [{ materialId: CAP, quantity: 1 }] })).rejects.toMatchObject({
      statusCode: 400,
      code: 'PRICE_LIST_REQUIRED',
    });
    expect(store.createOrder).not.toHaveBeenCalled();
  });

  it('A7.2: đơn trực tiếp không dòng, không bảng giá: tạo được (chỉ phí vận chuyển)', async () => {
    const { store, service } = setup();
    await service.create(actor(), { customerId: CUSTOMER, shipping: { amount: 100_000 } });
    expect(store.createOrder.mock.calls[0][1]).toMatchObject({ source: 'DIRECT', priceListId: null, lines: [], totals: { totalAmount: 110_000 } });
  });

  it('đơn trực tiếp chọn bảng giá: giá theo bảng đã chọn; bảng sai, không có, đã tắt thì 400', async () => {
    const { store, service } = setup();
    await service.create(actor(), { customerId: CUSTOMER, priceListId: PL2, lines: [{ materialId: CAP, quantity: 1 }] });
    expect(store.createOrder.mock.calls[0][1]).toMatchObject({ priceListId: PL2, lines: [{ listPrice: 1_100_000, priceSource: 'GROUP_LIST' }] });
    const create = (priceListId: string) => service.create(actor(), { customerId: CUSTOMER, priceListId, lines: [{ materialId: CAP, quantity: 1 }] });
    await expect(create('x')).rejects.toMatchObject({ code: 'INVALID_REFERENCE' });
    await expect(create('a0000000-0000-4000-8000-000000000099')).rejects.toMatchObject({ code: 'PRICE_LIST_NOT_FOUND' });
    await expect(create(PL_OFF)).rejects.toMatchObject({ code: 'PRICE_LIST_NOT_EFFECTIVE' });
  });

  it('A7.3, A7.4: đơn từ hợp đồng bắt buộc bảng giá; dòng có giá hợp đồng vẫn lấy giá hợp đồng', async () => {
    const { store, service } = setup(order(), contract);
    await expect(service.create(actor(), { contractId: CONTRACT, lines: [{ materialId: CAP, quantity: 1 }] })).rejects.toMatchObject({
      code: 'PRICE_LIST_REQUIRED',
    });
    await service.create(actor(), { contractId: CONTRACT, priceListId: PL2, lines: [{ materialId: CAP, quantity: 1 }] });
    expect(store.createOrder.mock.calls[0][1]).toMatchObject({ priceListId: PL2, lines: [{ priceSource: 'CONTRACT', listPrice: 900_000 }] });
  });

  it('A7.5: đơn từ báo giá giữ bảng giá của báo giá: priceListId gửi kèm bị bỏ qua, không tính lại', async () => {
    const { store, service, pricing } = setup(order({ source: 'QUOTE' }));
    await service.update(actor(), ORDER, { revision: 5, priceListId: PL2, note: 'Ghi chú' });
    expect(store.updateDraft).toHaveBeenCalledWith(
      TENANT,
      ORDER,
      5,
      expect.objectContaining({ priceListId: PL, note: 'Ghi chú', totals: order().totals }),
      undefined,
      USER,
      undefined,
    );
    expect(pricing.priceListsForPricing).not.toHaveBeenCalled();
  });

  it('A7.6: sửa đơn nháp đổi bảng giá: tính lại dòng theo bảng mới', async () => {
    const { store, service } = setup(order({ lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 2)] }));
    await service.update(actor(), ORDER, { revision: 5, priceListId: PL2 });
    const [, , , header, lines] = store.updateDraft.mock.calls[0];
    expect(header).toMatchObject({ priceListId: PL2, totals: { netAmount: 2_200_000 } });
    // Không gửi dòng thì giữ dòng (chỉ ghi lại tổng).
    expect(lines).toBeUndefined();
    await expect(service.update(actor(), ORDER, { revision: 5, priceListId: null })).rejects.toMatchObject({ code: 'PRICE_LIST_REQUIRED' });
    await expect(service.update(actor(), ORDER, { revision: 5, priceListId: PL_OFF })).rejects.toMatchObject({ code: 'PRICE_LIST_NOT_EFFECTIVE' });
  });

  it('A7.7: chỉ đổi kho giữ hàng theo dòng: không tính lại giá, không đòi bảng giá', async () => {
    const { store, service, pricing } = setup(order({ priceListId: null, priceListCode: null, priceListName: null, priceListStatus: null }));
    await service.update(actor(), ORDER, { revision: 5, lineWarehouses: [{ lineId: 'l1', warehouseCode: 'kho-2' }] });
    expect(store.updateDraft).toHaveBeenCalledWith(
      TENANT,
      ORDER,
      5,
      expect.objectContaining({ priceListId: null }),
      undefined,
      USER,
      [{ lineId: 'l1', warehouseCode: 'KHO-2' }],
    );
    expect(pricing.priceListsForPricing).not.toHaveBeenCalled();
    expect(pricing.priceListRef).not.toHaveBeenCalled();
  });

  it('A7.8: đơn không còn Nháp: không đổi được bảng giá (409)', async () => {
    const { store, service } = setup(order({ status: 'CONFIRMED' }));
    await expect(service.update(actor(), ORDER, { revision: 5, priceListId: PL2 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORDER_NOT_EDITABLE',
    });
    expect(store.updateDraft).not.toHaveBeenCalled();
  });
});

describe('SalesOrderService: thuế suất sửa tay ở dòng', () => {
  const contract = {
    id: CONTRACT,
    code: 'HD1',
    status: 'ACTIVE',
    validFrom: '2026-01-01',
    validTo: null,
    customerId: CUSTOMER,
    ownerUserId: USER,
    warehouseCode: null,
  } as unknown as ContractDetail;

  it('đơn trực tiếp: lưu thuế suất sửa tay, thuế dòng theo thuế suất đó, không đánh dấu ghi đè giá', async () => {
    const { store, service } = setup();
    await service.create(actor(), {
      customerId: CUSTOMER,
      priceListId: PL2,
      lines: [
        { materialId: CAP, quantity: 1, overrideVatRate: 5 },
        { materialId: CAP, quantity: 1, overrideVatRate: null },
      ],
    });
    const [first, second] = store.createOrder.mock.calls[0][1].lines;
    expect(first).toMatchObject({ overrideVatRate: 5, vatRate: 5, vatAmount: 55_000, overridden: false });
    expect(second).toMatchObject({ overrideVatRate: null, overridden: false });
    expect(second.vatRate).not.toBe(5);
  });

  it('đơn từ hợp đồng lập theo báo giá: đúng giá, thuế suất của hợp đồng (báo giá), không áp chính sách, không ghi đè', async () => {
    const fromQuote = {
      ...contract,
      quoteId: 'q-1',
      lines: [{ materialId: CAP, materialCode: 'QA-KHO-CAP', unit: 'cái', unitPrice: 900_000, vatRate: 8, quantity: 10, materialKind: 'STOCK' }],
    } as unknown as ContractDetail;
    const { store, service, pricing } = setup(order(), fromQuote);
    pricing.policiesForPricing = async () => [
      {
        id: 'p1',
        code: 'CK5',
        name: 'Chiết khấu 5%',
        priority: 1,
        stacking: 'STACK',
        exclusive: false,
        percent: 5,
        validFrom: '2026-01-01',
        validTo: null,
        status: 'ACTIVE',
        appliesToAllCustomers: true,
        rules: [],
      },
    ];
    await service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 3 }] });
    expect(store.createOrder.mock.calls[0][1].lines[0]).toMatchObject({
      priceSource: 'CONTRACT',
      unitPrice: 900_000,
      discountPercent: 0,
      appliedPolicies: [],
      overridden: false,
      overrideUnitPrice: null,
      vatRate: 8,
      lineAmount: 2_700_000,
      vatAmount: 216_000,
    });
    await expect(
      service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 1, overrideUnitPrice: 800_000 }] }),
    ).rejects.toMatchObject({ code: 'CONTRACT_PRICE_LOCKED' });
    await expect(
      service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 1, overrideVatRate: 0 }] }),
    ).rejects.toMatchObject({ code: 'CONTRACT_PRICE_LOCKED' });
    expect(store.createOrder).toHaveBeenCalledTimes(1);
  });

  it('đơn từ hợp đồng lập theo báo giá: mặt hàng ngoài hợp đồng bị chặn, báo đúng dòng', async () => {
    const fromQuote = { ...contract, quoteId: 'q-1', lines: [] } as unknown as ContractDetail;
    const { store, service } = setup(order(), fromQuote);
    await expect(service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 1 }] })).rejects.toMatchObject({
      statusCode: 400,
      code: 'CONTRACT_ITEM_NOT_IN_QUOTE',
      message: expect.stringContaining('Dòng 1: mặt hàng QA-KHO-CAP (Cái) không có trong hợp đồng HD1'),
    });
    expect(store.createOrder).not.toHaveBeenCalled();
  });

  it('đơn từ hợp đồng lập theo báo giá: tổng số lượng các đơn vượt hợp đồng thì không lưu, nêu mặt hàng và số lượng', async () => {
    const fromQuote = {
      ...contract,
      quoteId: 'q-1',
      lines: [{ materialId: CAP, materialCode: 'QA-KHO-CAP', unit: 'Cái', unitPrice: 900_000, vatRate: 8, quantity: 10, materialKind: 'STOCK' }],
    } as unknown as ContractDetail;
    const { store, service } = setup(order(), fromQuote);
    store.contractOrderedQuantities.mockResolvedValue(new Map([[`${CAP}|cái`, 8]]));
    await expect(service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 3 }] })).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONTRACT_QUANTITY_EXCEEDED',
      message: expect.stringContaining('QA-KHO-CAP (Cái): các đơn của hợp đồng HD1 lên tới 11, vượt 10'),
    });
    expect(store.createOrder).not.toHaveBeenCalled();
    // Đủ số lượng còn lại thì lưu được.
    await service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 2 }] });
    expect(store.createOrder).toHaveBeenCalledTimes(1);
  });

  it('đơn từ hợp đồng độc lập: vượt số lượng hợp đồng vẫn lưu được, đơn Nháp chỉ hiện cảnh báo', async () => {
    const standalone = {
      ...contract,
      quoteId: null,
      lines: [{ materialId: CAP, materialCode: 'QA-KHO-CAP', unit: 'Cái', unitPrice: 900_000, vatRate: 10, quantity: 1, materialKind: 'STOCK' }],
    } as unknown as ContractDetail;
    const { store, service } = setup(order({ contractId: CONTRACT, source: 'CONTRACT' }), standalone);
    store.contractOrderedQuantities.mockResolvedValue(new Map([[`${CAP}|cái`, 5]]));
    await service.create(actor(), { contractId: CONTRACT, priceListId: PL, lines: [{ materialId: CAP, quantity: 3 }] });
    expect(store.createOrder).toHaveBeenCalledTimes(1);
    const detail = await service.get(actor(), ORDER);
    expect(detail.quantityWarnings?.[0]).toContain('QA-KHO-CAP (Cái)');
  });

  it('đơn từ hợp đồng: thuế suất sửa tay thay thuế suất hợp đồng', async () => {
    const { store, service } = setup(order(), contract);
    await service.create(actor(), { contractId: CONTRACT, priceListId: PL2, lines: [{ materialId: CAP, quantity: 1, overrideVatRate: 0 }] });
    expect(store.createOrder.mock.calls[0][1].lines[0]).toMatchObject({ priceSource: 'CONTRACT', overrideVatRate: 0, vatRate: 0, vatAmount: 0 });
  });

  it('sửa đơn nháp: dòng gửi lại mang thuế suất sửa tay; đổi bảng giá giữ thuế suất sửa tay của dòng cũ', async () => {
    const { store, service } = setup(order({ lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 2, { overrideVatRate: 8 })] }));
    await service.update(actor(), ORDER, { revision: 5, lines: [{ materialId: CAP, quantity: 2, overrideVatRate: 8 }] });
    expect(store.updateDraft.mock.calls[0][4]?.[0]).toMatchObject({ overrideVatRate: 8, vatRate: 8 });
    await service.update(actor(), ORDER, { revision: 5, priceListId: PL2 });
    // Không gửi dòng: tổng tính lại theo bảng mới với thuế suất sửa tay 8% của dòng cũ.
    expect(store.updateDraft.mock.calls[1][3]).toMatchObject({ totals: { netAmount: 2_200_000, vatAmount: 176_000 } });
  });

  it.each([-1, 101, 8.125])('thuế suất sửa tay %p: 400 kèm số dòng, không ghi', async (overrideVatRate) => {
    const { store, service } = setup();
    await expect(
      service.create(actor(), { customerId: CUSTOMER, priceListId: PL2, lines: [{ materialId: CAP, quantity: 1, overrideVatRate }] }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_LINE', details: { line: 1 } });
    expect(store.createOrder).not.toHaveBeenCalled();
  });
});

describe('QuoteConversionService (TC-QUO-12)', () => {
  it('báo giá chưa khách chấp nhận trả 409; đã chấp nhận thì chuyển với đợt giao sau 7 ngày', async () => {
    const conversion = { convert: jest.fn().mockResolvedValue({ created: true }) };
    const quotes = { getQuote: jest.fn().mockResolvedValue({ status: 'PENDING', convertedAt: null }) };
    const service = new QuoteConversionService(conversion, quotes, { resolve: async () => ({ kind: 'all' }) }, () => new Date('2026-10-27T03:00:00Z'));
    await expect(service.convert(actor(), ORDER)).rejects.toMatchObject({ statusCode: 409, code: 'QUOTE_NOT_ACCEPTED' });
    quotes.getQuote.mockResolvedValue({ status: 'ACCEPTED', convertedAt: null });
    await service.convert(actor(), ORDER);
    expect(conversion.convert).toHaveBeenCalledWith(TENANT, ORDER, { today: '2026-10-27', plannedDate: '2026-11-03' }, USER);
    await expect(service.convert(actor({ canWriteOrder: false }), ORDER)).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('SalesOrderService: kho giữ hàng theo từng dòng (D3-37)', () => {
  const MUC = '33333333-3333-4333-8333-333333333333';
  const twoWarehouses = (extra: Partial<SalesOrderDetail> = {}) =>
    order({
      lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10, { warehouseCode: 'KHO-2' }), { ...line('l2', MUC, 'QA-KHO-MUC', 'STOCK', 3), lineNo: 2 }],
      ...extra,
    });

  it('phần giữ của hợp đồng chỉ dùng cho dòng cùng kho với dòng hợp đồng', async () => {
    const contract = {
      id: CONTRACT,
      code: 'HD1',
      status: 'ACTIVE',
      validFrom: '2026-01-01',
      validTo: null,
      warehouseCode: 'KHO-1',
      reservation: { reservationId: 'rc', reservationCode: 'GHK', status: 'HELD', expiresAt: null },
      lines: [{ materialId: CAP, unit: 'Cái', materialKind: 'STOCK', quantity: 15, warehouseCode: 'KHO-2' }],
    } as unknown as ContractDetail;
    const sameWarehouse = setup(order({ contractId: CONTRACT, source: 'CONTRACT', lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10, { warehouseCode: 'KHO-2' })] }), contract);
    sameWarehouse.store.contractReservationUsage.mockResolvedValue(new Map());
    await sameWarehouse.service.confirm(actor(), ORDER, { revision: 5 });
    expect(sameWarehouse.inventory.reserve).not.toHaveBeenCalled();
    const otherWarehouse = setup(order({ contractId: CONTRACT, source: 'CONTRACT' }), contract);
    otherWarehouse.store.contractReservationUsage.mockResolvedValue(new Map());
    await otherWarehouse.service.confirm(actor(), ORDER, { revision: 5 });
    expect(otherWarehouse.store.confirm.mock.calls[0][4].lines).toEqual([]);
  });

  it('đợt giao có hàng ở nhiều kho mà chưa chọn kho xuất: báo tách đợt theo kho', async () => {
    const confirmed = twoWarehouses({
      status: 'CONFIRMED',
      deliveries: [
        {
          id: DELIVERY, code: 'DH-01', seq: 1, plannedDate: '2026-11-01', warehouseCode: null, address: null, note: null, status: 'PLANNED',
          issueDocumentId: null, issueDocumentCode: null, requestedAt: null, issuedAt: null, late: false,
          lines: [
            { id: 'dl1', orderLineId: 'l1', lineNo: 1, materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: '', unit: 'Cái', materialKind: 'STOCK', plannedQuantity: 4, deliveredQuantity: 0, actualCost: 0, serials: [] },
            { id: 'dl2', orderLineId: 'l2', lineNo: 2, materialId: MUC, materialCode: 'QA-KHO-MUC', materialName: '', unit: 'Cái', materialKind: 'STOCK', plannedQuantity: 1, deliveredQuantity: 0, actualCost: 0, serials: [] },
          ],
        },
      ],
    });
    const { inventory, service } = setup(confirmed);
    await expect(service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({
      code: 'WAREHOUSE_REQUIRED',
      message: expect.stringContaining('KHO-2, KHO-1'),
    });
    expect(inventory.createIssueRequest).not.toHaveBeenCalled();
  });
});

describe('SalesOrderService: yêu cầu xuất kho toàn bộ (PA1)', () => {
  const MUC = '88888888-8888-4888-8888-888888888888';
  const held = (quantity: number, extra: Partial<SalesOrderLine> = {}): Partial<SalesOrderLine> => ({
    reservationId: 'r-id',
    reservationCode: 'GH001',
    reservationStatus: 'HELD',
    reservationSource: 'ORDER',
    reservedQuantity: quantity,
    ...extra,
  });
  const lines = (extra: { l1?: Partial<SalesOrderLine>; l3?: Partial<SalesOrderLine> } = {}) => [
    line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10, { warehouseCode: 'KHO-2', ...held(10), ...extra.l1 }),
    line('l2', BT, 'QA-KHO-BT', 'SERVICE', 1),
    { ...line('l3', MUC, 'QA-KHO-MUC', 'STOCK', 3, { ...held(3), ...extra.l3 }), lineNo: 3 },
  ];
  type Plan = SalesOrderDetail['deliveries'][number];
  const plan = (id: string, code: string, entries: [string, string, number][], extra: Partial<Plan> = {}): Plan => ({
    id,
    code,
    seq: Number(code.slice(-1)),
    plannedDate: '2026-11-01',
    warehouseCode: null,
    address: null,
    note: null,
    status: 'PLANNED',
    issueDocumentId: null,
    issueDocumentCode: null,
    requestedAt: null,
    issuedAt: null,
    late: false,
    lines: entries.map(([orderLineId, materialId, quantity]) => ({
      id: `${id}-${orderLineId}`,
      orderLineId,
      lineNo: 1,
      materialId,
      materialCode: materialId === CAP ? 'QA-KHO-CAP' : materialId === BT ? 'QA-KHO-BT' : 'QA-KHO-MUC',
      materialName: '',
      unit: 'Cái',
      materialKind: materialId === BT ? 'SERVICE' : 'STOCK',
      plannedQuantity: quantity,
      deliveredQuantity: 0,
      actualCost: 0,
      serials: [],
    })),
    ...extra,
  });
  const confirmed = (extra: Partial<SalesOrderDetail> = {}) => order({ status: 'CONFIRMED', deliveryAddress: 'Công trình A', lines: lines(), ...extra });
  /** Đơn sau khi store ghi các đợt: đợt mới n1 (KHO-2 + dịch vụ), n2 (KHO-1). */
  const afterPlan = () =>
    confirmed({
      revision: 6,
      deliveries: [
        plan('n1', 'DH2600001-01', [['l1', CAP, 10], ['l2', BT, 1]], { warehouseCode: 'KHO-2', plannedDate: '2026-10-27' }),
        plan('n2', 'DH2600001-02', [['l3', MUC, 3]], { warehouseCode: 'KHO-1', plannedDate: '2026-10-27' }),
      ],
    });

  it('chia phần còn lại theo kho giữ hàng của dòng, ngày hôm nay, địa chỉ của đơn; gửi Kho từng đợt trừ đúng phần giữ', async () => {
    const { store, inventory, service } = setup(confirmed());
    store.getOrder.mockResolvedValueOnce(confirmed()).mockResolvedValue(afterPlan());
    store.applyIssuePlan.mockResolvedValue(['n1', 'n2']);
    const result = await service.requestIssueAll(actor(), ORDER, { revision: 5 });
    expect(store.applyIssuePlan).toHaveBeenCalledWith(
      TENANT,
      ORDER,
      5,
      [
        expect.objectContaining({ deliveryId: null, changed: true, warehouseCode: 'KHO-2', plannedDate: '2026-10-27', address: 'Công trình A', lines: [{ orderLineId: 'l1', quantity: 10 }, { orderLineId: 'l2', quantity: 1 }] }),
        expect.objectContaining({ deliveryId: null, changed: true, warehouseCode: 'KHO-1', lines: [{ orderLineId: 'l3', quantity: 3 }] }),
      ],
      USER,
    );
    expect(inventory.createIssueRequest.mock.calls.map(([, request]) => request)).toEqual([
      expect.objectContaining({ idempotencyKey: 'crm-delivery:n1', warehouseCode: 'KHO-2', lines: [{ materialCode: 'QA-KHO-CAP', quantity: 10, reservationId: 'r-id' }] }),
      expect.objectContaining({ idempotencyKey: 'crm-delivery:n2', warehouseCode: 'KHO-1', lines: [{ materialCode: 'QA-KHO-MUC', quantity: 3, reservationId: 'r-id' }] }),
    ]);
    // Bước sau không so revision (đợt đã khoá ở trạng thái Kế hoạch), để đợt thứ hai vẫn ghi được.
    expect(store.markDeliveryRequested).toHaveBeenCalledWith(TENANT, ORDER, null, 'n1', { documentId: 'doc-1', documentCode: 'PX001' }, USER);
    expect(store.markDeliveryRequested).toHaveBeenCalledTimes(2);
    expect(result.requested.map((entry) => entry.deliveryId)).toEqual(['n1', 'n2']);
    expect(result.failed).toEqual([]);
  });

  it('ngày giao dự kiến còn tới thì đợt mới lấy ngày đó; ngày chọn tay đứng trước', async () => {
    const future = setup(confirmed({ expectedDeliveryDate: '2026-11-10' }));
    future.store.applyIssuePlan.mockResolvedValue([]);
    await future.service.requestIssueAll(actor(), ORDER, { revision: 5 });
    expect(future.store.applyIssuePlan.mock.calls[0][3][0].plannedDate).toBe('2026-11-10');
    const chosen = setup(confirmed({ expectedDeliveryDate: '2026-11-10' }));
    chosen.store.applyIssuePlan.mockResolvedValue([]);
    await chosen.service.requestIssueAll(actor(), ORDER, { revision: 5, plannedDate: '2026-11-02' });
    expect(chosen.store.applyIssuePlan.mock.calls[0][3][0].plannedDate).toBe('2026-11-02');
  });

  it('đợt Kế hoạch có sẵn chưa chọn kho mà có hàng ở nhiều kho (đợt mặc định khi chuyển báo giá) được tách theo kho', async () => {
    const existing = confirmed({
      lines: lines({ l1: { plannedQuantity: 10 }, l3: { plannedQuantity: 3 } }).map((entry) => (entry.id === 'l2' ? { ...entry, plannedQuantity: 1 } : entry)),
      deliveries: [plan(DELIVERY, 'DH2600001-01', [['l1', CAP, 10], ['l2', BT, 1], ['l3', MUC, 3]], { address: 'Kho khách', note: 'Gọi trước' })],
    });
    const { store, service } = setup(existing);
    store.applyIssuePlan.mockResolvedValue([]);
    await service.requestIssueAll(actor(), ORDER, { revision: 5 });
    expect(store.applyIssuePlan.mock.calls[0][3]).toEqual([
      expect.objectContaining({ deliveryId: DELIVERY, changed: true, warehouseCode: 'KHO-2', plannedDate: '2026-11-01', lines: [{ orderLineId: 'l1', quantity: 10 }, { orderLineId: 'l2', quantity: 1 }] }),
      expect.objectContaining({ deliveryId: null, changed: true, warehouseCode: 'KHO-1', plannedDate: '2026-11-01', address: 'Kho khách', note: 'Gọi trước', lines: [{ orderLineId: 'l3', quantity: 3 }] }),
    ]);
  });

  it('kiểm phần giữ trước khi gửi Kho: báo đúng dòng, không ghi đợt, không gọi Kho', async () => {
    const lost = setup(confirmed({ lines: lines({ l3: { reservationStatus: 'EXPIRED', reservedQuantity: 0 } }) }));
    await expect(lost.service.requestIssueAll(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'RESERVATION_LOST',
      message: expect.stringContaining('Dòng 3 (QA-KHO-MUC): phần giữ hàng đã hết hạn'),
    });
    expect(lost.store.applyIssuePlan).not.toHaveBeenCalled();
    expect(lost.inventory.createIssueRequest).not.toHaveBeenCalled();

    // Đợt có sẵn chọn tay kho khác kho đang giữ hàng; dòng khác còn giữ không đủ (một phần đang chờ Kho xuất).
    const wrong = setup(
      confirmed({
        lines: lines({ l1: { plannedQuantity: 4 }, l3: { plannedQuantity: 2, reservedQuantity: 2 } }),
        deliveries: [
          plan(DELIVERY, 'DH2600001-01', [['l1', CAP, 4]], { warehouseCode: 'KHO-1' }),
          plan('rq', 'DH2600001-02', [['l3', MUC, 2]], { status: 'REQUESTED', warehouseCode: 'KHO-1', issueDocumentId: 'doc-0' }),
        ],
      }),
    );
    const error = await wrong.service.requestIssueAll(actor(), ORDER, { revision: 5 }).catch((cause: CrmError) => cause);
    expect(error).toMatchObject({ statusCode: 409, code: 'ISSUE_PRECHECK_FAILED' });
    expect((error as CrmError).details?.['lines']).toEqual([
      expect.objectContaining({ lineNo: 1, code: 'RESERVATION_WAREHOUSE_MISMATCH', message: expect.stringContaining('giữ ở kho KHO-2, nhưng đợt DH2600001-01 xuất từ kho KHO-1') }),
      expect.objectContaining({ lineNo: 3, code: 'RESERVATION_INSUFFICIENT', message: expect.stringContaining('phần còn giữ ở kho KHO-1 là 0, không đủ 1 cần xuất') }),
    ]);
    expect(wrong.store.applyIssuePlan).not.toHaveBeenCalled();
  });

  it('dòng chưa từng giữ hàng hoặc phần giữ đã xuất đủ: xuất từ tồn khả dụng như trước', async () => {
    const free = confirmed({ lines: lines({ l1: { reservationStatus: null, reservationCode: null, reservationId: null, reservedQuantity: 0 } }) });
    const { store, service } = setup(free);
    store.applyIssuePlan.mockResolvedValue([]);
    await expect(service.requestIssueAll(actor(), ORDER, { revision: 5 })).resolves.toMatchObject({ requested: [], failed: [] });
    expect(store.applyIssuePlan).toHaveBeenCalled();
  });

  it('một đợt gửi lỗi không chặn đợt khác; kết quả báo đợt đã gửi và đợt lỗi để bấm lại', async () => {
    const { store, inventory, service } = setup(confirmed());
    store.getOrder.mockResolvedValueOnce(confirmed()).mockResolvedValue(afterPlan());
    store.applyIssuePlan.mockResolvedValue(['n1', 'n2']);
    inventory.createIssueRequest
      .mockRejectedValueOnce(new CrmError('INVENTORY_UNAVAILABLE', 'Không kết nối được Kho. Vui lòng thử lại sau.', 503))
      .mockResolvedValueOnce({ documentId: 'doc-2', documentCode: 'PX002', status: 'DRAFT' });
    const result = await service.requestIssueAll(actor(), ORDER, { revision: 5 });
    expect(result.failed).toEqual([
      { deliveryId: 'n1', deliveryCode: 'DH2600001-01', warehouseCode: 'KHO-2', code: 'INVENTORY_UNAVAILABLE', message: 'Không kết nối được Kho. Vui lòng thử lại sau.' },
    ]);
    expect(result.requested).toEqual([{ deliveryId: 'n2', deliveryCode: 'DH2600001-02', warehouseCode: 'KHO-1', documentCode: 'PX002' }]);
    expect(store.markDeliveryRequested).toHaveBeenCalledTimes(1);
  });

  it('bấm lại: đợt lỗi còn Kế hoạch được gửi lại cùng khoá; đợt từng bị Kho huỷ thì khoá có số lần', async () => {
    const retry = confirmed({
      lines: lines({ l1: { plannedQuantity: 10 }, l3: { plannedQuantity: 3 } }).map((entry) => (entry.id === 'l2' ? { ...entry, plannedQuantity: 1 } : entry)),
      deliveries: [
        plan('n1', 'DH2600001-01', [['l1', CAP, 10], ['l2', BT, 1]], { warehouseCode: 'KHO-2' }),
        plan('n2', 'DH2600001-02', [['l3', MUC, 3]], { status: 'REQUESTED', warehouseCode: 'KHO-1', issueDocumentId: 'doc-2' }),
      ],
    });
    const { store, inventory, service } = setup(retry);
    store.applyIssuePlan.mockResolvedValue(['n1']);
    store.issueAttempts.mockResolvedValue(new Map([['n1', 2]]));
    await service.requestIssueAll(actor(), ORDER, { revision: 5 });
    expect(store.applyIssuePlan.mock.calls[0][3]).toEqual([expect.objectContaining({ deliveryId: 'n1', changed: false })]);
    expect(inventory.createIssueRequest).toHaveBeenCalledTimes(1);
    expect(inventory.createIssueRequest.mock.calls[0][1].idempotencyKey).toBe('crm-delivery:n1:2');
  });

  it('không còn gì để xuất, đơn chưa xác nhận, không có quyền: từ chối', async () => {
    const done = confirmed({
      status: 'DELIVERING',
      lines: lines({ l1: { plannedQuantity: 10 }, l3: { plannedQuantity: 3 } }).map((entry) => (entry.id === 'l2' ? { ...entry, plannedQuantity: 1 } : entry)),
    });
    await expect(setup(done).service.requestIssueAll(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({ code: 'NOTHING_TO_ISSUE' });
    await expect(setup(order()).service.requestIssueAll(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({ code: 'ORDER_NOT_CONFIRMED' });
    await expect(setup(confirmed()).service.requestIssueAll(actor({ canWriteOrder: false }), ORDER, { revision: 5 })).rejects.toMatchObject({ statusCode: 403 });
    await expect(setup(confirmed()).service.requestIssueAll(actor(), ORDER, { revision: 4 })).rejects.toMatchObject({ code: 'STALE_VERSION' });
  });

  it('đơn vừa bị huỷ giữa lúc gửi Kho: huỷ luôn chứng từ vừa tạo; bản cũ thì giữ chứng từ để gửi lại cùng khoá', async () => {
    const one = confirmed({ deliveries: [plan(DELIVERY, 'DH2600001-01', [['l1', CAP, 4]])], lines: lines({ l1: { plannedQuantity: 4 } }) });
    const gone = setup(one);
    gone.store.markDeliveryRequested.mockRejectedValue(new CrmError('INVALID_ORDER_TRANSITION', 'Đơn đang ở trạng thái "Huỷ".', 409));
    await expect(gone.service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ code: 'INVALID_ORDER_TRANSITION' });
    expect(gone.inventory.cancelIssueRequest).toHaveBeenCalledWith(TENANT, expect.objectContaining({ documentId: 'doc-1', sourceId: DELIVERY }));
    const stale = setup(one);
    stale.store.markDeliveryRequested.mockRejectedValue(new CrmError('STALE_VERSION', 'Bản cũ.', 409));
    await expect(stale.service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ code: 'STALE_VERSION' });
    expect(stale.inventory.cancelIssueRequest).not.toHaveBeenCalled();
  });

  it('yêu cầu xuất từng đợt: đợt xuất từ kho khác kho giữ hàng bị chặn (A3)', async () => {
    const legacy = confirmed({ deliveries: [plan(DELIVERY, 'DH2600001-01', [['l1', CAP, 4]], { warehouseCode: 'KHO-1' })] });
    const { inventory, service } = setup(legacy);
    await expect(service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ code: 'RESERVATION_WAREHOUSE_MISMATCH' });
    expect(inventory.createIssueRequest).not.toHaveBeenCalled();
  });

  it('lập đợt nhiều kho mà không chọn kho xuất: báo tách đợt, không lấy kho mặc định của đơn (A3)', async () => {
    const { store, service } = setup(confirmed());
    await expect(
      service.saveDelivery(actor(), ORDER, null, { revision: 5, plannedDate: '2026-11-05', lines: [{ orderLineId: 'l1', quantity: 1 }, { orderLineId: 'l3', quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'WAREHOUSE_REQUIRED', message: expect.stringContaining('KHO-2, KHO-1') });
    await service.saveDelivery(actor(), ORDER, null, { revision: 5, plannedDate: '2026-11-05', lines: [{ orderLineId: 'l1', quantity: 1 }] });
    expect(store.saveDelivery).toHaveBeenCalledWith(TENANT, ORDER, 5, null, expect.objectContaining({ warehouseCode: 'KHO-2' }), USER);
  });
});

describe('SalesOrderService: rút yêu cầu xuất (PA2)', () => {
  const requested = () =>
    order({
      status: 'DELIVERING',
      deliveries: [
        {
          id: DELIVERY, code: 'DH-01', seq: 1, plannedDate: '2026-11-01', warehouseCode: 'KHO-1', address: null, note: null, status: 'REQUESTED',
          issueDocumentId: 'doc-1', issueDocumentCode: 'PX001', requestedAt: '2026-10-27T01:00:00Z', issuedAt: null, late: false, lines: [],
        },
      ],
    });

  it('huỷ chứng từ nháp ở Kho (gửi người làm) rồi đưa đợt về Kế hoạch', async () => {
    const { store, inventory, service } = setup(requested());
    await service.cancelIssueRequest(actor(), ORDER, DELIVERY, { revision: 5, reason: 'Khách dời ngày' });
    expect(inventory.cancelIssueRequest).toHaveBeenCalledWith(TENANT, { documentId: 'doc-1', sourceId: DELIVERY, reason: 'Khách dời ngày', actorUserId: USER });
    expect(store.revertIssueRequest).toHaveBeenCalledWith(TENANT, ORDER, DELIVERY, 'doc-1', { actorId: USER, reason: 'Rút yêu cầu xuất PX001: Khách dời ngày' });
  });

  it('Kho đã ghi sổ: báo không huỷ được, đợt giữ nguyên chờ sự kiện xuất kho', async () => {
    const { store, inventory, service } = setup(requested());
    inventory.cancelIssueRequest.mockRejectedValue(new CrmError('ISSUE_REQUEST_POSTED', 'Kho đã ghi sổ.', 409));
    await expect(service.cancelIssueRequest(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ code: 'ISSUE_ALREADY_POSTED', statusCode: 409 });
    expect(store.revertIssueRequest).not.toHaveBeenCalled();
  });

  it('Kho không còn chứng từ: vẫn đưa đợt về Kế hoạch; đợt chưa yêu cầu xuất thì từ chối', async () => {
    const missing = setup(requested());
    missing.inventory.cancelIssueRequest.mockRejectedValue(new CrmError('STOCK_DOCUMENT_NOT_FOUND', 'Không tìm thấy.', 422));
    await missing.service.cancelIssueRequest(actor(), ORDER, DELIVERY, { revision: 5 });
    expect(missing.store.revertIssueRequest).toHaveBeenCalled();
    const planned = setup(order({ status: 'CONFIRMED', deliveries: [{ ...requested().deliveries[0], status: 'PLANNED', issueDocumentId: null }] }));
    await expect(planned.service.cancelIssueRequest(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({ code: 'DELIVERY_NOT_REQUESTED' });
    expect(planned.inventory.cancelIssueRequest).not.toHaveBeenCalled();
  });
});

describe('SalesOrderService: vật tư không còn trong Kho', () => {
  const GONE = '99999999-9999-4999-8999-999999999999';
  const GONE2 = '88888888-8888-4888-8888-888888888880';
  const withGone = (status: SalesOrderDetail['status'] = 'DRAFT', extra: Partial<SalesOrderDetail> = {}) =>
    order({
      status,
      lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10), { ...line('l2', GONE, '22222', 'STOCK', 3), lineNo: 2 }],
      ...extra,
    });
  const plannedGone = () =>
    ({
      id: DELIVERY, code: 'DH-01', seq: 1, plannedDate: '2026-11-01', warehouseCode: 'KHO-1', address: null, note: null, status: 'PLANNED',
      issueDocumentId: null, issueDocumentCode: null, requestedAt: null, issuedAt: null, late: false,
      lines: [{ id: 'dl2', orderLineId: 'l2', lineNo: 2, materialId: GONE, materialCode: '22222', materialName: '', unit: 'Cái', materialKind: 'STOCK', plannedQuantity: 1, deliveredQuantity: 0, actualCost: 0, serials: [] }],
    }) as SalesOrderDetail['deliveries'][number];

  it('đọc đơn: chỉ dòng có id không còn ở Kho mang cờ materialMissing; hỏi Kho một lần theo lô', async () => {
    const { service, store } = setup(withGone(), undefined, { gone: [GONE] });
    const detail = await service.get(actor(), ORDER);
    expect(detail.lines[0].materialMissing).toBeUndefined();
    expect(detail.lines[1]).toMatchObject({ materialMissing: true });
    expect(detail.lines[1].materialCodeInKho).toBeUndefined();
    expect(store.getOrder).toHaveBeenCalledTimes(1);
  });

  it('mã còn ở Kho dưới id khác (tạo lại): vẫn đánh dấu, kèm materialCodeInKho', async () => {
    const { service } = setup(withGone(), undefined, { gone: [GONE], recreatedCodes: ['22222'] });
    expect((await service.get(actor(), ORDER)).lines[1]).toMatchObject({ materialMissing: true, materialCodeInKho: true });
  });

  it('Kho không trả lời: không đánh dấu sai dòng nào, đọc đơn vẫn thành công', async () => {
    const { service } = setup(withGone(), undefined, { down: true });
    const detail = await service.get(actor(), ORDER);
    expect(detail.lines.some((entry) => entry.materialMissing)).toBe(false);
  });

  it('cache ngắn: đọc đơn liên tiếp không hỏi Kho lại; Kho lỗi thì tạm không hỏi lại ngay', async () => {
    const ok = setup(withGone(), undefined, { gone: [GONE] });
    await ok.service.get(actor(), ORDER);
    await ok.service.get(actor(), ORDER);
    const catalog = (ok.service as unknown as { catalog: { materials: jest.Mock } }).catalog;
    expect(catalog.materials).toHaveBeenCalledTimes(1);
    const down = setup(withGone(), undefined, { down: true });
    await down.service.get(actor(), ORDER);
    await down.service.get(actor(), ORDER);
    expect((down.service as unknown as { catalog: { materials: jest.Mock } }).catalog.materials).toHaveBeenCalledTimes(1);
  });

  it('xác nhận đơn có dòng hàng mất vật tư: 409 nói tên mã, số dòng và hướng xử lý; không giữ hàng, không đánh giá hạn mức', async () => {
    const { service, inventory, credit, store } = setup(withGone(), undefined, { gone: [GONE] });
    await expect(service.confirm(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'MATERIAL_NOT_IN_INVENTORY',
      message: expect.stringMatching(/yêu cầu xuất kho cho đơn DH2600001: dòng 2 \(22222\) dùng vật tư đã bị xoá khỏi Kho.*Chọn vật tư thay thế hoặc xoá dòng/),
      details: { lines: [{ lineNo: 2, materialCode: '22222', materialId: GONE }] },
    });
    expect(inventory.reserve).not.toHaveBeenCalled();
    expect(credit.evaluate).not.toHaveBeenCalled();
    expect(store.confirm).not.toHaveBeenCalled();
  });

  it('dòng dịch vụ mất vật tư không chặn xác nhận', async () => {
    const serviceGone = order({ lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10), { ...line('l2', GONE, 'DV-TT-0010', 'SERVICE', 1), lineNo: 2 }] });
    const { service, store } = setup(serviceGone, undefined, { gone: [GONE] });
    await service.confirm(actor(), ORDER, { revision: 5 });
    expect(store.confirm).toHaveBeenCalled();
  });

  it('yêu cầu xuất một đợt có dòng mất vật tư: 409 nói huỷ đơn lập đơn mới (đơn đã xác nhận), không gọi Kho', async () => {
    const { service, inventory } = setup(withGone('CONFIRMED', { deliveries: [plannedGone()] }), undefined, { gone: [GONE] });
    await expect(service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'MATERIAL_NOT_IN_INVENTORY',
      message: expect.stringMatching(/yêu cầu xuất kho cho đơn DH2600001: dòng 2 \(22222\).*huỷ đơn rồi lập đơn mới/),
    });
    expect(inventory.createIssueRequest).not.toHaveBeenCalled();
  });

  it('yêu cầu xuất kho toàn bộ: chặn trước khi lập đợt', async () => {
    const { service, store, inventory } = setup(withGone('CONFIRMED'), undefined, { gone: [GONE] });
    await expect(service.requestIssueAll(actor(), ORDER, { revision: 5 })).rejects.toMatchObject({ code: 'MATERIAL_NOT_IN_INVENTORY', statusCode: 409 });
    expect(store.applyIssuePlan).not.toHaveBeenCalled();
    expect(inventory.createIssueRequest).not.toHaveBeenCalled();
  });

  it('Kho từ chối MATERIAL_NOT_FOUND khi tạo yêu cầu xuất: cùng lỗi tiếng Việt', async () => {
    const detail = order({
      status: 'CONFIRMED',
      lines: [line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10, { reservationId: 'r-id', reservationCode: 'GH001', reservationStatus: 'HELD', reservedQuantity: 10 })],
      deliveries: [{ ...plannedGone(), lines: [{ ...plannedGone().lines[0], orderLineId: 'l1', materialId: CAP, materialCode: 'QA-KHO-CAP' }] }],
    });
    const { service, inventory } = setup(detail);
    inventory.createIssueRequest.mockRejectedValue(new CrmError('MATERIAL_NOT_FOUND', 'Không tìm thấy vật tư QA-KHO-CAP.', 422));
    await expect(service.requestIssue(actor(), ORDER, DELIVERY, { revision: 5 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'MATERIAL_NOT_IN_INVENTORY',
      message: expect.stringContaining('QA-KHO-CAP'),
    });
  });

  it('đơn Nháp còn dòng hỏng: đổi vật tư một dòng, bỏ dòng hỏng khác vẫn lưu được (dòng hỏng còn lại giữ bản chụp)', async () => {
    const detail = order({
      lines: [
        line('l1', CAP, 'QA-KHO-CAP', 'STOCK', 10),
        { ...line('l2', GONE, '22222', 'STOCK', 3, { unit: 'Bộ' }), lineNo: 2 },
        { ...line('l3', GONE2, '3333', 'STOCK', 2), lineNo: 3 },
      ],
    });
    const { service, store } = setup(detail, undefined, { gone: [GONE, GONE2] });
    // Bỏ dòng 2 (hỏng), giữ dòng 3 (hỏng) nguyên: không bị chặn bởi "không có trong danh mục Kho".
    await service.update(actor(), ORDER, {
      revision: 5,
      lines: [
        { materialId: CAP, quantity: 10 },
        { materialId: GONE2, quantity: 2 },
      ],
    });
    const saved = store.updateDraft.mock.calls[0][4] as unknown as { materialId: string; materialCode: string; unitPrice: number }[];
    expect(saved.map((entry) => [entry.materialId, entry.materialCode])).toEqual([
      [CAP, 'QA-KHO-CAP'],
      [GONE2, '3333'],
    ]);
    // Bảng giá không có giá của vật tư đã xoá: giữ đơn giá đã tính của dòng (1), không báo "chưa có giá".
    expect(saved[1].unitPrice).toBe(1);
  });

  it('dòng mới (không có sẵn trong đơn) với vật tư không có ở Kho vẫn bị từ chối như cũ', async () => {
    const { service } = setup(order(), undefined, { gone: [GONE] });
    await expect(
      service.update(actor(), ORDER, { revision: 5, lines: [{ materialId: CAP, quantity: 1 }, { materialId: GONE, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'INVALID_LINE', message: expect.stringContaining('không có trong danh mục Kho') });
  });
});
