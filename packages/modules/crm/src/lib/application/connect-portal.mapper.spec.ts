import type { ContractDetail, CrmDocument, SalesOrderDetail } from '@enterprise-platform/contracts-crm';
import { crmOrderProgress, crmOrderStage } from '@enterprise-platform/contracts-integration';
import { orderTitle, portalDocuments, receivableStatement, toPortalOrderDetail, toPortalOrderSummary } from './connect-portal.mapper.js';
import { ConnectPortalService } from './connect-portal.service.js';

const SECRET = {
  estUnitCost: 777001,
  actualCost: 777002,
  infoNote: 'GHI-CHU-NOI-BO-DON',
  note: 'GHI-CHU-NOI-BO',
  cancelReason: 'LY-DO-HUY-NOI-BO',
  ownerUserId: '99999999-9999-4999-8999-999999999999',
};

function order(overrides: Partial<SalesOrderDetail> = {}): SalesOrderDetail {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    code: 'DH2600042',
    source: 'QUOTE',
    customerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    customerCode: 'KH0123',
    customerName: 'Cty Minh Phát',
    contractId: '22222222-2222-4222-8222-222222222222',
    contractCode: 'HD2600050',
    quoteId: null,
    quoteCode: 'BG2600010',
    status: 'CONFIRMED',
    orderDate: '2026-12-05',
    expectedDeliveryDate: '2026-12-20',
    totalAmount: 120_000_000,
    ownerUserId: SECRET.ownerUserId,
    late: true,
    outstanding: 84_000_000,
    anyDelivered: false,
    updatedAt: '2026-12-22T02:00:00.000Z',
    warehouseCode: 'KHO1',
    deliveryAddress: 'KCN',
    note: SECRET.note,
    infoNote: SECRET.infoNote,
    infoNotedBy: SECRET.ownerUserId,
    infoNotedAt: null,
    priceDate: null,
    priceListId: null,
    priceListCode: 'BANG-GIA-NOI-BO',
    priceListName: 'Bảng giá nội bộ',
    priceListStatus: null,
    shipping: { amount: 0, vatRate: 0 },
    totals: { grossAmount: 1, discountAmount: 1, netAmount: 1, shippingAmount: 0, vatAmount: 1, totalAmount: 120_000_000 },
    revision: 3,
    lines: [
      {
        id: 'l1', lineNo: 1, materialId: 'm1', materialCode: 'M-77', materialName: 'Khuôn mẫu M-77', unit: 'bộ', materialKind: 'STOCK', category: null, quantity: 1,
        listPrice: 100, priceSource: 'PRICE_LIST', priceReferenceCode: null, appliedPolicies: [], discountPercent: 5, overridden: false, overrideUnitPrice: null,
        overrideDiscountPercent: null, overrideVatRate: null, unitPrice: 100, grossAmount: 100, discountAmount: 5, vatRate: 10, lineAmount: 95, vatAmount: 9.5, lineTotal: 120_000_000,
        estUnitCost: SECRET.estUnitCost, reservedQuantity: 1, plannedQuantity: 1, deliveredQuantity: 0, actualCost: SECRET.actualCost, serials: [], reservationId: null,
        reservationCode: null, reservationStatus: null, reservationSource: null,
      },
    ],
    deliveries: [
      { id: 'd1', code: 'GH1', seq: 1, plannedDate: '2026-12-20', warehouseCode: 'KHO1', address: null, note: 'GHI-CHU-DOT', status: 'PLANNED', issueDocumentId: null, issueDocumentCode: null, requestedAt: null, issuedAt: null, late: true, lines: [] },
    ],
    reservationExpiresAt: null,
    cancelReason: SECRET.cancelReason,
    closeReason: null,
    history: [
      { id: 'h1', at: '2026-12-05T01:00:00.000Z', action: 'create', fromStatus: null, toStatus: 'DRAFT', actorId: SECRET.ownerUserId, reason: 'LY-DO-NOI-BO' },
      { id: 'h2', at: '2026-12-06T01:00:00.000Z', action: 'confirm', fromStatus: 'DRAFT', toStatus: 'CONFIRMED', actorId: SECRET.ownerUserId, reason: null },
    ],
    createdAt: '2026-12-05T01:00:00.000Z',
    receivable: { debited: 120_000_000, collected: 36_000_000, adjusted: 0, outstanding: 84_000_000 },
    creditRequest: null,
    ...overrides,
  } as SalesOrderDetail;
}

function contract(overrides: Partial<ContractDetail> = {}): ContractDetail {
  return {
    id: '22222222-2222-4222-8222-222222222222', code: 'HD2600050', type: 'SALE', title: 'Hợp đồng khuôn M-77', customerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    customerCode: 'KH0123', customerName: 'Cty Minh Phát', status: 'ACTIVE', validFrom: '2026-12-06', validTo: '2027-03-31', value: 120_000_000, ownerUserId: SECRET.ownerUserId,
    quoteId: null, quoteCode: null, updatedAt: '2026-12-06T00:00:00.000Z', signedDate: '2026-12-06', warrantyMonths: 12, warehouseCode: null, note: SECRET.note, revision: 1, lines: [],
    paymentTerms: [
      { id: 't1', seq: 1, name: 'Cọc 30%', percent: 30, amount: 36_000_000, condition: 'SIGN', dueDate: '2026-12-07', dueDays: null, status: 'PAID', note: 'GHI-CHU-DOT-TT' },
      { id: 't2', seq: 2, name: 'Nghiệm thu 70%', percent: 70, amount: 84_000_000, condition: 'ACCEPTANCE', dueDate: null, dueDays: 7, status: 'PENDING', note: null },
    ],
    reservation: null, orders: [], history: [], createdAt: '2026-12-05T00:00:00.000Z',
    ...overrides,
  } as ContractDetail;
}

const doc = (overrides: Partial<CrmDocument>): CrmDocument => ({
  id: 'doc', entityType: 'contract', entityId: '22222222-2222-4222-8222-222222222222', folderId: null, documentType: null, name: 'HĐ', description: 'MO-TA-NOI-BO',
  audience: 'customer', currentVersionNo: 1, fileName: 'hd.pdf', contentType: 'application/pdf', sizeBytes: 10, lockedByUserId: SECRET.ownerUserId, lockedAt: null,
  createdBy: SECRET.ownerUserId, createdAt: '2026-12-06T00:00:00.000Z', updatedAt: '2026-12-06T00:00:00.000Z', ...overrides,
});

function leaks(value: unknown): string[] {
  const text = JSON.stringify(value);
  return Object.values(SECRET).map(String).filter((secret) => text.includes(secret)).concat(
    ['estUnitCost', 'actualCost', 'infoNote', 'appliedPolicies', 'priceSource', 'creditRequest', 'cancelReason', 'discountPercent', 'ownerUserId', 'lockedByUserId', 'description', 'GHI-CHU', 'LY-DO-NOI-BO', 'BANG-GIA-NOI-BO'].filter((key) => text.includes(key)),
  );
}

describe('ánh xạ Bán hàng → cổng khách (danh sách trắng)', () => {
  it('đơn và chi tiết không lọt giá vốn, ghi chú nội bộ, id người dùng ERP, chiết khấu nội bộ', () => {
    const input = { order: order(), contract: contract(), notice: { orderId: 'x', reason: 'chờ phôi thép nhập về', revisedDate: '2026-12-28', projectId: null }, ownerName: 'Lan', today: '2026-12-22' };
    expect(leaks(toPortalOrderSummary(input))).toEqual([]);
    expect(leaks(toPortalOrderDetail({ ...input, documents: [doc({}), doc({ id: 'noi-bo', audience: 'internal', name: 'BẢN NỘI BỘ' })] }))).toEqual([]);
  });

  it('chứng từ nội bộ không bao giờ ra cổng khách', () => {
    const out = portalDocuments([doc({ id: 'a' }), doc({ id: 'b', audience: 'internal' }), doc({ id: 'c', currentVersionNo: null })]);
    expect(out.map((d) => d.id)).toEqual(['a']);
  });

  it('đơn trễ: nhãn đỏ, số ngày trễ, lý do và ngày giao mới; tên người phụ trách (không id)', () => {
    const summary = toPortalOrderSummary({ order: order(), contract: contract(), notice: { orderId: 'x', reason: 'chờ phôi thép nhập về', revisedDate: '2026-12-28', projectId: null }, ownerName: 'Lan', today: '2026-12-22' });
    expect(summary).toMatchObject({ stage: 'in_progress', late: true, lateDays: 2, tone: 'danger', ownerName: 'Lan', delay: { lateDays: 2, revisedDate: '2026-12-28', reason: 'chờ phôi thép nhập về' } });
    expect(summary.summaryLine).toContain('Trễ 2 ngày');
    expect(summary.contract).toMatchObject({ code: 'HD2600050', signed: true, statusLabel: 'Đã ký' });
    expect(summary.paidPercent).toBe(30);
  });

  it('dòng thời gian: đặt hàng → ký HĐ → cọc → thực hiện (bước con từ nhật ký) → giao → nghiệm thu → hoàn tất', () => {
    const detail = toPortalOrderDetail({ order: order(), contract: contract(), notice: null, ownerName: 'Lan', today: '2026-12-22', documents: [doc({})] });
    expect(detail.timeline.map((s) => [s.label, s.state])).toEqual([
      ['Đặt hàng', 'done'],
      ['Ký hợp đồng', 'done'],
      ['Cọc 30%', 'done'],
      ['Thực hiện đơn hàng', 'current'],
      ['Giao hàng', 'todo'],
      ['Nghiệm thu 70%', 'todo'],
      ['Hoàn tất', 'todo'],
    ]);
    expect(detail.timeline[3].substeps?.map((s) => s.label)).toEqual(['Lập đơn', 'Xác nhận đơn']);
    expect(detail.contractDetail).toMatchObject({ documentId: 'doc', value: 120_000_000, mainTerms: ['Giao hàng: 20/12', 'Bảo hành 12 tháng'] });
    expect(detail.payment).toMatchObject({ total: 120_000_000, paid: 36_000_000, outstanding: 84_000_000, paidPercent: 30 });
  });

  it('hợp đồng Nháp → "Chờ ký hợp đồng", cần khách ký', () => {
    const summary = toPortalOrderSummary({ order: order({ status: 'DRAFT', late: false, deliveries: [], expectedDeliveryDate: null }), contract: contract({ status: 'DRAFT', signedDate: null }), notice: null, ownerName: null, today: '2026-12-22' });
    expect(summary).toMatchObject({ stage: 'awaiting_contract', progressPercent: 15, tone: 'warning', customerActions: ['sign_contract'] });
  });

  it('tên đơn: một dòng "tên × số", nhiều dòng "tên (n mục)"', () => {
    expect(orderTitle(order())).toBe('Khuôn mẫu M-77 × 1');
    const many = order({ lines: [...order().lines, { ...order().lines[0], id: 'l2', materialName: 'Ốc' }] });
    expect(orderTitle(many)).toBe('Khuôn mẫu M-77 (2 mục)');
  });

  it('đối chiếu công nợ một tháng tính lùi từ số dư hiện tại', () => {
    const statement = receivableStatement(
      {
        balance: 150_000_000,
        entries: [
          { entryDate: '2026-12-02', amount: 21_600_000 } as never,
          { entryDate: '2026-11-20', amount: 100_000_000 } as never,
          { entryDate: '2026-11-25', amount: -30_000_000 } as never,
          { entryDate: '2026-10-02', amount: 58_400_000 } as never,
        ],
      },
      '2026-11',
      '2026-12-22',
    );
    expect(statement).toEqual({ month: '2026-11', label: 'Công nợ T11', opening: 58_400_000, debit: 100_000_000, credit: 30_000_000, closing: 128_400_000, entryCount: 2 });
  });
});

describe('giai đoạn và tiến độ đơn (hàm thuần)', () => {
  it('suy giai đoạn theo trạng thái, hợp đồng, cọc', () => {
    expect(crmOrderStage({ status: 'DONE', contractStatus: null, depositPending: false })).toBe('done');
    expect(crmOrderStage({ status: 'PARTIAL', contractStatus: 'ACTIVE', depositPending: false })).toBe('delivering');
    expect(crmOrderStage({ status: 'CONFIRMED', contractStatus: 'DRAFT', depositPending: true })).toBe('awaiting_contract');
    expect(crmOrderStage({ status: 'CONFIRMED', contractStatus: 'ACTIVE', depositPending: true })).toBe('awaiting_deposit');
    expect(crmOrderStage({ status: 'CONFIRMED', contractStatus: 'ACTIVE', depositPending: false })).toBe('in_progress');
  });

  it('% tiến độ: đã giao và dự án Workspace (lấy phần lớn hơn), có trần theo giai đoạn', () => {
    expect(crmOrderProgress({ stage: 'in_progress', deliveredRatio: 0, projectPercent: 50 })).toBe(58);
    expect(crmOrderProgress({ stage: 'in_progress', deliveredRatio: 0.2, projectPercent: null })).toBe(41);
    expect(crmOrderProgress({ stage: 'delivering', deliveredRatio: 1 })).toBe(89);
    expect(crmOrderProgress({ stage: 'done', deliveredRatio: 0 })).toBe(100);
    expect(crmOrderProgress({ stage: 'cancelled', deliveredRatio: 1 })).toBe(0);
  });
});

describe('ConnectPortalService lọc chặt theo khách hàng đã gắn', () => {
  const customerId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const other = order({ id: '33333333-3333-4333-8333-333333333333', customerId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' });
  const service = new ConnectPortalService({
    customers: { getCustomer: async () => undefined } as never,
    groups: {} as never,
    orders: {
      listOrders: async () => ({ items: [order(), other], nextCursor: null }),
      getOrder: async (_t: string, _s: unknown, id: string) => [order(), other].find((o) => o.id === id),
    } as never,
    contracts: { getContract: async () => contract() } as never,
    receivables: {} as never,
    documents: {
      listDocuments: async () => [doc({ id: 'a' }), doc({ id: 'nb', audience: 'internal' })],
      findDocument: async (_t: string, id: string) => (id === '44444444-4444-4444-8444-444444444444' ? doc({ id, audience: 'internal' }) : doc({ id, entityType: 'sales_order', entityId: other.id })),
      findDownloadVersion: async () => ({ objectKey: 'k', version: { fileName: 'a.pdf' } }),
    } as never,
    storage: { createDownloadUrl: async () => 'https://signed' } as never,
    warranty: {} as never,
    promotions: {} as never,
    people: { people: async () => [{ userId: SECRET.ownerUserId, displayName: 'Lan' }] } as never,
    portal: {
      notices: async () => new Map(),
      documentEntityCustomer: async (_t: string, _type: string, id: string) => (id === other.id ? other.customerId : customerId),
    } as never,
    scopes: { resolve: async () => ({ kind: 'all' as const }) },
    now: () => new Date('2026-12-22T03:00:00Z'),
  });

  it('danh sách chỉ có đơn của đúng khách', async () => {
    const items = await service.orders('t', customerId);
    expect(items.map((o) => o.code)).toEqual(['DH2600042']);
    expect(leaks(items)).toEqual([]);
  });

  it('đơn của khách khác: 404', async () => {
    await expect(service.order('t', customerId, other.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('chi tiết chỉ mang chứng từ hướng ra khách', async () => {
    const detail = await service.order('t', customerId, order().id);
    expect(detail.documents.map((d) => d.id)).toEqual(['a', 'a']);
  });

  it('tải chứng từ: nội bộ hoặc của khách khác đều 404', async () => {
    await expect(service.documentDownload('t', customerId, '44444444-4444-4444-8444-444444444444')).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.documentDownload('t', customerId, '55555555-5555-4555-8555-555555555555')).rejects.toMatchObject({ statusCode: 404 });
  });
});
