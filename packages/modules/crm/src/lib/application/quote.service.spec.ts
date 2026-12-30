import {
  CRM_NO_CAPABILITIES,
  DEFAULT_QUOTE_APPROVAL_SETTINGS,
  QUOTE_FREE_LINE_ID_PREFIX,
  type ApprovalBinding,
  type QuoteDetail,
  type QuoteLine,
  type QuotePriceHistoryVisibility,
  type QuoteStatus,
  type QuoteVersion,
} from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './crm-actor.js';
import type { CrmDataScopeService } from './data-scope.js';
import type { CatalogMaterial, CatalogReader, PricingStore } from './pricing-store.port.js';
import type { QuoteFormStore } from './quote-form-store.port.js';
import type { ApprovalLinks, EditableQuote, PriceHistoryQuery, PriceHistoryRecord, QuoteSettingsStore, QuoteStore } from './quote-store.port.js';
import { QuoteService } from './quote.service.js';
import type { CustomerStore, OpportunityStore } from './sales-store.port.js';

const QUOTE_ID = '40000000-0000-4000-8000-000000000001';
const CAP = '11111111-1111-4111-8111-111111111111';
const BT = '22222222-2222-4222-8222-222222222222';
const NV1 = '00000000-0000-4000-8000-000000000001';
/** Bảng giá đang dùng của phiên bản mẫu. */
const PL = 'a0000000-0000-4000-8000-000000000001';
/** Bảng giá khác: Cáp 1.200.000, không có Gói bảo trì. */
const PL2 = 'a0000000-0000-4000-8000-000000000002';
/** Bảng giá đã tắt. */
const PL_OFF = 'a0000000-0000-4000-8000-000000000003';
/** Bảng giá chỉ hiệu lực nửa đầu năm 2026. */
const PL_H1 = 'a0000000-0000-4000-8000-000000000004';
const PL_MISSING = 'a0000000-0000-4000-8000-000000000099';
const TN = '00000000-0000-4000-8000-000000000002';

const seller: CrmActor = { ...CRM_NO_CAPABILITIES, tenantId: 't1', userId: NV1, displayName: 'NV1', canWriteQuote: true };
const lead: CrmActor = { ...seller, userId: TN, displayName: 'TN', canApproveQuote: true };

class FakeCatalog implements CatalogReader {
  calls = 0;
  constructor(private readonly known: CatalogMaterial[]) {}
  async materials(_tenant: string, ids: readonly string[]) {
    this.calls += 1;
    return new Map(this.known.filter((material) => ids.includes(material.id)).map((material) => [material.id, material]));
  }
  async search() {
    return this.known;
  }
}

const catalog = () =>
  new FakeCatalog([
    { id: CAP, code: 'QA-KHO-CAP', name: 'Cáp', unit: 'Cái', category: null, kind: 'STOCK', avgCost: 800_000, totalAvailable: 70, tradeCategory: 'Dây cáp' },
    { id: BT, code: 'QA-KHO-BT', name: 'Gói bảo trì', unit: 'Gói', category: null, kind: 'SERVICE', avgCost: null, totalAvailable: null },
  ]);

const PRICE_LISTS = [
  {
    id: PL,
    code: 'BG-105',
    name: 'Bảng giá 105%',
    listType: 'DERIVED' as const,
    validFrom: '2026-01-01',
    validTo: null,
    status: 'ACTIVE' as const,
    items: [
      { materialId: CAP, unit: 'Cái', price: 1_000_000, vatRate: 10 },
      { materialId: BT, unit: 'Gói', price: 500_000, vatRate: 10 },
    ],
  },
  {
    id: PL2,
    code: 'BG-120',
    name: 'Bảng giá 120%',
    listType: 'DERIVED' as const,
    validFrom: '2026-01-01',
    validTo: null,
    status: 'ACTIVE' as const,
    items: [{ materialId: CAP, unit: 'Cái', price: 1_200_000, vatRate: 8 }],
  },
  {
    id: PL_OFF,
    code: 'BG-TAT',
    name: 'Bảng giá đã tắt',
    listType: 'MANUAL' as const,
    validFrom: '2026-01-01',
    validTo: null,
    status: 'INACTIVE' as const,
    items: [{ materialId: CAP, unit: 'Cái', price: 900_000, vatRate: 10 }],
  },
  {
    id: PL_H1,
    code: 'BG-H1',
    name: 'Bảng giá nửa đầu năm',
    listType: 'DERIVED' as const,
    validFrom: '2026-01-01',
    validTo: '2026-06-30',
    status: 'ACTIVE' as const,
    items: [{ materialId: CAP, unit: 'Cái', price: 950_000, vatRate: 10 }],
  },
];

const pricing: PricingStore = {
  contractPricesForPricing: async () => [],
  discountCapPercent: async () => 50,
  saveDiscountCapPercent: async () => undefined,
  // Như store thật: chỉ trả bảng đã chọn.
  priceListsForPricing: jest.fn(async (_t: string, _date: string, priceListId: string | null) =>
    PRICE_LISTS.filter((list) => list.id === priceListId),
  ),
  priceListRef: jest.fn(async (_t: string, id: string) => {
    const list = PRICE_LISTS.find((entry) => entry.id === id);
    return list
      ? { id: list.id, code: list.code, name: list.name, listType: list.listType, status: list.status, validFrom: list.validFrom, validTo: list.validTo }
      : undefined;
  }),
  policiesForPricing: async () => [],
  // Cáp có giá đúng ĐVT; gói bảo trì chỉ có giá theo "Thùng" (khác ĐVT "Gói" của Kho) nên không tính được.
  pricedMaterials: jest.fn(async () => [
    { materialId: CAP, code: 'QA-KHO-CAP', units: ['cái'] },
    { materialId: BT, code: 'QA-KHO-BT', units: ['thùng'] },
  ]),
};

function quoteLine(extra: Partial<QuoteLine>): QuoteLine {
  return {
    id: 'line-1',
    lineNo: 1,
    materialId: CAP,
    materialCode: 'QA-KHO-CAP',
    materialName: 'Cáp',
    unit: 'Cái',
    materialKind: 'STOCK',
    category: null,
    quantity: 10,
    listPrice: 1_000_000,
    priceSource: 'STANDARD_LIST',
    priceReferenceCode: 'BG-CHUAN',
    appliedPolicies: [],
    policyPercent: 0,
    discountPercent: 0,
    cappedAt: null,
    overridden: false,
    overrideUnitPrice: null,
    overrideDiscountPercent: null,
    overrideVatRate: null,
    unitPrice: 1_000_000,
    grossAmount: 10_000_000,
    discountAmount: 0,
    vatRate: 10,
    lineAmount: 10_000_000,
    vatAmount: 1_000_000,
    lineTotal: 11_000_000,
    estUnitCost: 800_000,
    estCost: 8_000_000,
    margin: 20,
    availableStock: null,
    ...extra,
  };
}

function version(
  status: QuoteStatus,
  versionNo = 1,
  lines: QuoteLine[] = [quoteLine({})],
  submittedBy: string | null = null,
  extra: Partial<QuoteVersion> = {},
): QuoteVersion {
  const net = lines.reduce((sum, line) => sum + line.lineAmount, 0);
  const gross = lines.reduce((sum, line) => sum + line.grossAmount, 0);
  const cost = lines.reduce((sum, line) => sum + line.estCost, 0);
  return {
    id: `v-${versionNo}`,
    versionNo,
    status,
    revision: 3,
    validUntil: '2099-12-31',
    priceDate: null,
    pricedOn: null,
    priceListId: PL,
    priceListCode: 'BG-105',
    priceListName: 'Bảng giá 105%',
    priceListStatus: 'ACTIVE',
    note: null,
    shipping: { amount: 0, vatRate: 10, cost: 0 },
    totals: {
      grossAmount: gross,
      discountAmount: gross - net,
      netAmount: net,
      shippingAmount: 0,
      vatAmount: net / 10,
      totalAmount: net * 1.1,
      estCost: cost,
      profit: net - cost,
      marginPercent: net ? Math.round(((net - cost) / net) * 10000) / 100 : null,
      discountPercent: gross ? Math.round(((gross - net) / gross) * 1000000) / 10000 : 0,
    },
    requiresApproval: false,
    approvalReasons: [],
    submittedAt: null,
    submittedBy,
    approvedAt: null,
    approvedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    decisionReason: null,
    sentAt: null,
    respondedAt: null,
    supersededAt: null,
    createdAt: '',
    layoutSnapshot: null,
    sellerLogo: null,
    promotions: [],
    form: {
      quoteName: null,
      quoteDate: null,
      templateId: null,
      templateName: null,
      quoteTypeId: null,
      quoteTypeName: null,
      discountMode: 'LINE',
      taxMode: 'LINE',
      orderDiscount: { percent: 0, amount: 0, inputKind: null },
      orderTax: { percent: 0, amount: 0, inputKind: null },
      fees: [],
      customFields: {},
      extraFields: [],
      lineColumns: [],
      hiddenLineColumns: [],
      lineColumnOrder: [],
      feesAmount: 0,
      organizationId: null,
      organizationName: null,
      seller: null,
    },
    lines,
    ...extra,
  };
}

function setup(current: QuoteVersion, options: { currentVersion?: number; form?: QuoteFormStore; binding?: Partial<ApprovalBinding>; procedure?: QuoteDetail['procedure']; opportunities?: unknown } = {}) {
  const currentVersion = options.currentVersion ?? current.versionNo;
  const editable = (): EditableQuote => ({
    head: {
      id: QUOTE_ID,
      code: 'BG2600001',
      opportunityId: null,
      customerId: 'c1',
      customerName: 'Công ty A',
      customerGroupId: null,
      ownerUserId: NV1,
      status: current.status,
      currentVersion,
    },
    version: current,
  });
  const detail = (): QuoteDetail => ({
    id: QUOTE_ID,
    code: 'BG2600001',
    opportunityId: null,
    opportunityName: null,
    customerId: 'c1',
    customerCode: 'KH1',
    customerName: 'Công ty A',
    ownerUserId: NV1,
    status: current.status,
    currentVersion,
    quoteName: null,
    validUntil: current.validUntil,
    totalAmount: current.totals.totalAmount,
    updatedAt: '',
    acceptedVersion: null,
    convertedAt: null,
    createdAt: '',
    versions: [],
    version: current,
    procedure: options.procedure ?? null,
    history: [],
    approvalCheck: null,
  });
  const quotes = {
    getQuote: jest.fn(async () => detail()),
    createQuote: jest.fn(async () => QUOTE_ID),
    loadForEdit: jest.fn(async () => editable()),
    saveVersion: jest.fn(async () => 2),
    submit: jest.fn(async (_t: string, _q: string, _b: unknown, submission: { procedure: unknown }) => (submission.procedure ? 'link-1' : null)),
    transition: jest.fn(async () => undefined),
  } as unknown as jest.Mocked<QuoteStore>;
  const settings: QuoteSettingsStore = {
    approvalSettings: async () => DEFAULT_QUOTE_APPROVAL_SETTINGS,
    saveApprovalSettings: async () => undefined,
    bindings: async () => [],
    binding: async (_t, kind) => ({
      kind,
      mode: 'DIRECT',
      procedureDefinitionId: null,
      procedureDefinitionName: null,
      updatedAt: null,
      ...options.binding,
    }),
    saveBinding: async () => undefined,
  };
  const links = { start: jest.fn(async () => undefined) } as unknown as jest.Mocked<ApprovalLinks>;
  const scopes = {
    resolve: jest.fn(async () => ({ kind: 'all' as const })),
    assertNotBranchOnly: jest.fn(async () => undefined),
  } as unknown as CrmDataScopeService;
  const reportingLines = {
    snapshot: async () => ({
      positions: [
        { id: 'p-tn', reportsToPositionId: null },
        { id: 'p-nv1', reportsToPositionId: 'p-tn' },
      ],
      assignments: [
        { userId: TN, positionId: 'p-tn' },
        { userId: NV1, positionId: 'p-nv1' },
      ],
    }),
  };
  const fakeCatalog = catalog();
  const service = new QuoteService(
    quotes,
    settings,
    pricing,
    fakeCatalog,
    {} as CustomerStore,
    (options.opportunities ?? {}) as OpportunityStore,
    scopes,
    links,
    reportingLines,
    () => new Date('2026-10-27T03:00:00Z'),
    undefined,
    options.form,
  );
  return { service, quotes, links, catalog: fakeCatalog };
}

describe('QuoteService', () => {
  it('kiểm quyền và trạng thái khi nhận phản hồi, không tin dòng trùng hay phiên bản cũ', async () => {
    const { service, quotes } = setup(version('SENT'));
    const row = {
      lineId: 'line-1',
      incoming: { name: 'Cáp', origin: '', unit: 'Cái', quantity: 8, material: 900000, labor: null },
      quantity: true,
      price: false,
      remove: false,
      add: false,
    };
    const req = { revision: 3, source: 'FEEDBACK' as const, sheet: 'Lần 1', file: 'test.xlsx', rows: [row] };
    await expect(service.changes(lead, QUOTE_ID, 1, req)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.changes({ ...seller, canWriteQuote: false }, QUOTE_ID, 1, req)).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(service.changes(seller, QUOTE_ID, 1, { ...req, revision: 2 })).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.changes(seller, QUOTE_ID, 1, { ...req, rows: [row, row] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.changes(seller, QUOTE_ID, 1, { ...req, rows: [{ ...row, lineId: 'other' }] })).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
    await service.changes(seller, QUOTE_ID, 1, req);
    expect(quotes.saveVersion.mock.calls[0][3]).toBe('NEW_VERSION');
    expect(quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ quantity: 8, unitPrice: 1000000 });
  });
  it('người khác không được đọc trao đổi, giả danh quản lý hoặc gửi phần trăm không hợp lệ', async () => {
    const { service } = setup(version('DRAFT'));
    const input = { revision: 3, signal: 'ADVICE' as const, text: 'Thử giảm giá', nextAt: null, reduction: 105 };
    await expect(service.reviews({ ...seller, userId: TN }, QUOTE_ID)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.addReview(seller, QUOTE_ID, 1, input)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.addReview(lead, QUOTE_ID, 1, input)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('TC-QUO-01/02/03: thêm dòng lấy mặt hàng, giá vốn từ danh mục Kho; dịch vụ không cần tồn', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, []));
    await service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: CAP, quantity: 10 });
    const write = quotes.saveVersion.mock.calls[0][4];
    expect(quotes.saveVersion.mock.calls[0][3]).toBe('IN_PLACE');
    expect(write.lines[0]).toMatchObject({ materialCode: 'QA-KHO-CAP', unit: 'Cái', estUnitCost: 800_000, estCost: 8_000_000, margin: 20 });

    await service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: BT, quantity: 5 });
    const service5 = quotes.saveVersion.mock.calls[1][4].lines[0];
    expect(service5).toMatchObject({ materialKind: 'SERVICE', unit: 'Gói', estUnitCost: null, lineAmount: 2_500_000 });
  });

  it('A6.17 tìm mặt hàng theo báo giá: chỉ mặt hàng có giá trong bảng giá đã chọn, đúng ĐVT; không theo báo giá thì cả danh mục', async () => {
    const { service } = setup(version('DRAFT', 1, []));
    const priced = await service.catalogMaterials(seller, { search: 'ca', quoteId: QUOTE_ID, versionNo: '1' });
    expect(priced).toEqual({ items: [expect.objectContaining({ id: CAP })], nextCursor: null });
    // Lấy dư một dòng để biết còn trang sau.
    expect(pricing.pricedMaterials).toHaveBeenLastCalledWith('t1', expect.objectContaining({ customerId: 'c1', priceListId: PL, search: 'ca', limit: 31 }));
    const all = await service.catalogMaterials(seller, { search: 'ca' });
    expect(all.items.map((material) => material.id)).toEqual([CAP, BT]);
    expect(all.nextCursor).toBeNull();
  });

  it('tìm mặt hàng theo trang: còn trang sau thì trả mã cuối làm cursor; lọc nhóm hàng hoá, dịch vụ', async () => {
    const { service } = setup(version('DRAFT', 1, []));
    const first = await service.catalogMaterials(seller, { limit: '1' });
    expect(first).toEqual({ items: [expect.objectContaining({ id: CAP })], nextCursor: 'QA-KHO-CAP' });
    const pricedFirst = await service.catalogMaterials(seller, { limit: '1', quoteId: QUOTE_ID, versionNo: '1', cursor: 'QA-KHO-A' });
    expect(pricedFirst.nextCursor).toBe('QA-KHO-CAP');
    expect(pricing.pricedMaterials).toHaveBeenLastCalledWith('t1', expect.objectContaining({ cursor: 'QA-KHO-A', limit: 2 }));
    // Cáp là hàng hoá: lọc dịch vụ thì không còn mặt hàng nào có giá.
    const services = await service.catalogMaterials(seller, { quoteId: QUOTE_ID, versionNo: '1', kind: 'SERVICE' });
    expect(services.items).toEqual([]);
    // Lọc phân loại theo bảng giá: so với phân loại ở Kho, không phân biệt hoa thường.
    const cable = await service.catalogMaterials(seller, { quoteId: QUOTE_ID, versionNo: '1', tradeCategory: 'dây CÁP' });
    expect(cable.items.map((material) => material.id)).toEqual([CAP]);
    const none = await service.catalogMaterials(seller, { quoteId: QUOTE_ID, versionNo: '1', tradeCategory: 'Chiếu sáng' });
    expect(none.items).toEqual([]);
    // Bản giả không đọc được phân loại: trả rỗng, không lỗi.
    await expect(service.catalogTradeCategories(seller, 'STOCK')).resolves.toEqual([]);
    await expect(service.catalogMaterials(seller, { quoteId: 'khong-phai-id', versionNo: '1' })).rejects.toThrow('Không tìm thấy báo giá');
  });

  it('TC-QW-14/15: chèn lô trước một dòng; số dòng liên tục; vị trí không có thì 400 LINE_POSITION_INVALID', async () => {
    const lines = [1, 2, 3].map((lineNo) => quoteLine({ id: `line-${lineNo}`, lineNo, quantity: lineNo }));
    const { service, quotes } = setup(version('DRAFT', 1, lines));
    await service.addLines(seller, QUOTE_ID, '1', {
      revision: 3,
      beforeLineNo: 2,
      lines: [{ materialId: BT, quantity: 7 }, { materialId: CAP, quantity: 8 }],
    });
    const write = quotes.saveVersion.mock.calls[0][4];
    expect(write.lines.map((line) => [line.lineNo, line.id.startsWith('line-') ? line.id : 'new', line.quantity])).toEqual([
      [1, 'line-1', 1],
      [2, 'new', 7],
      [3, 'new', 8],
      [4, 'line-2', 2],
      [5, 'line-3', 3],
    ]);
    await service.addLines(seller, QUOTE_ID, '1', { revision: 3, beforeLineNo: 1, lines: [{ materialId: BT, quantity: 9 }] });
    expect(quotes.saveVersion.mock.calls[1][4].lines.map((line) => line.quantity)).toEqual([9, 1, 2, 3]);
    // Không truyền: thêm cuối như cũ.
    await service.addLines(seller, QUOTE_ID, '1', { revision: 3, lines: [{ materialId: BT, quantity: 4 }] });
    expect(quotes.saveVersion.mock.calls[2][4].lines.map((line) => line.quantity)).toEqual([1, 2, 3, 4]);
    for (const beforeLineNo of [0, 4, 99, -1, 1.5, '2']) {
      await expect(
        service.addLines(seller, QUOTE_ID, '1', { revision: 3, beforeLineNo: beforeLineNo as number, lines: [{ materialId: BT, quantity: 1 }] }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'LINE_POSITION_INVALID' });
    }
    expect(quotes.saveVersion).toHaveBeenCalledTimes(3);
  });

  describe('đổi thứ tự dòng (lineSequence)', () => {
    const LINE_COLUMN = { id: 'ghichu1', label: 'Ghi chú', type: 'TEXT' as const, visible: true };
    const draft = (status: QuoteStatus = 'DRAFT', extra: Partial<QuoteVersion> = {}) =>
      version(
        status,
        1,
        [
          quoteLine({ id: 'line-1', lineNo: 1, quantity: 1 }),
          quoteLine({ id: 'line-2', lineNo: 2, quantity: 2, overrideUnitPrice: 900_000, plantName: 'Nhà máy A', voltageKv: 22, deviceName: 'MBA T1' }),
          quoteLine({ id: 'line-3', lineNo: 3, quantity: 3, materialId: BT, materialKind: 'SERVICE', unit: 'Gói' }),
          quoteLine({ id: 'line-4', lineNo: 4, quantity: 4, overrideVatRate: 5 }),
        ],
        null,
        extra,
      );
    const NEXT = ['line-4', 'line-2', 'line-1', 'line-3'];

    it('BE-01, BE-02: đúng thứ tự mới, số dòng từ 1; id, giá ghi đè, thiết bị, thuế sửa tay đi theo dòng', async () => {
      const { service, quotes } = setup(draft());
      await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT });
      expect(quotes.saveVersion.mock.calls[0][3]).toBe('IN_PLACE');
      const { lines } = quotes.saveVersion.mock.calls[0][4];
      expect(lines.map((line) => [line.lineNo, line.id, line.quantity])).toEqual([
        [1, 'line-4', 4],
        [2, 'line-2', 2],
        [3, 'line-1', 1],
        [4, 'line-3', 3],
      ]);
      expect(lines[0]).toMatchObject({ overrideVatRate: 5 });
      expect(lines[1]).toMatchObject({ overrideUnitPrice: 900_000, plantName: 'Nhà máy A', voltageKv: 22, deviceName: 'MBA T1' });
    });

    it('BE-02: ô của cột thêm nhanh giữ đúng theo id dòng', async () => {
      const base = draft();
      const cells = { [LINE_COLUMN.id]: 'giữ theo dòng 2' };
      const current = {
        ...base,
        form: { ...base.form, lineColumns: [LINE_COLUMN] },
        lines: base.lines.map((line) => (line.id === 'line-2' ? { ...line, extraValues: cells } : line)),
      } as QuoteVersion;
      const { service, quotes } = setup(current);
      await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT });
      expect(quotes.saveVersion.mock.calls[0][4].form.lineValues).toEqual({ 'line-2': cells });
    });

    it('không gửi thì giữ thứ tự cũ', async () => {
      const { service, quotes } = setup(draft());
      await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, note: 'x' });
      expect(quotes.saveVersion.mock.calls[0][4].lines.map((line) => line.id)).toEqual(['line-1', 'line-2', 'line-3', 'line-4']);
    });

    it.each([
      ['thiếu', ['line-1', 'line-2', 'line-3']],
      ['thừa', [...NEXT, 'line-9']],
      ['trùng', ['line-1', 'line-1', 'line-2', 'line-3']],
      ['rỗng', []],
      ['không phải mảng', 'line-1'],
      ['null', null],
    ])('BE-03: danh sách %s thì 400 LINE_ORDER_INVALID, không ghi', async (_name, lineSequence) => {
      const { service, quotes } = setup(draft());
      await expect(
        service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: lineSequence as string[] }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'LINE_ORDER_INVALID' });
      expect(quotes.saveVersion).not.toHaveBeenCalled();
    });

    it('BE-04: revision cũ thì 409 STALE_VERSION, không ghi', async () => {
      const { service, quotes } = setup(draft());
      await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 2, lineSequence: NEXT })).rejects.toMatchObject({
        statusCode: 409,
        code: 'STALE_VERSION',
      });
      expect(quotes.saveVersion).not.toHaveBeenCalled();
    });

    it.each(['APPROVED', 'SENT'] as const)('BE-05: báo giá %s thì 409 QUOTE_NOT_DRAFT, không sinh phiên bản mới', async (status) => {
      const { service, quotes } = setup(draft(status));
      await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT })).rejects.toMatchObject({
        statusCode: 409,
        code: 'QUOTE_NOT_DRAFT',
      });
      expect(quotes.saveVersion).not.toHaveBeenCalled();
    });

    it('BE-06: không có quyền lập báo giá thì 403; ngoài phạm vi thì 404', async () => {
      const { service, quotes } = setup(draft());
      await expect(
        service.updateVersion({ ...seller, canWriteQuote: false }, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT }),
      ).rejects.toMatchObject({ statusCode: 403 });
      quotes.loadForEdit.mockResolvedValue(undefined);
      await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT })).rejects.toMatchObject({ statusCode: 404 });
      expect(quotes.saveVersion).not.toHaveBeenCalled();
    });

    it('BE-07: giá tính lại theo bảng giá hiện tại; bảng giá đã tắt thì 400, không ghi', async () => {
      const { service, quotes } = setup(draft('DRAFT', { priceListId: PL }));
      await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT });
      // Dòng 3 chụp giá 1.000.000 nhưng bảng giá ghi 500.000: lưu theo bảng giá.
      expect(quotes.saveVersion.mock.calls[0][4].lines.find((line) => line.id === 'line-3')).toMatchObject({ listPrice: 500_000 });
      const off = setup(draft('DRAFT', { priceListId: PL_OFF }));
      await expect(off.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineSequence: NEXT })).rejects.toMatchObject({
        statusCode: 400,
        code: 'PRICE_LIST_NOT_EFFECTIVE',
      });
      expect(off.quotes.saveVersion).not.toHaveBeenCalled();
    });
  });

  it('mặt hàng không có trong danh mục Kho: 400', async () => {
    const { service } = setup(version('DRAFT', 1, []));
    await expect(
      service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: '99999999-9999-4999-8999-999999999999', quantity: 1 }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'MATERIAL_NOT_FOUND' });
  });

  it('TC-QUO-05: sửa phiên bản Đã duyệt sinh phiên bản mới với dòng mới', async () => {
    const { service, quotes } = setup(version('APPROVED'));
    await service.updateLine(seller, QUOTE_ID, '1', 'line-1', { revision: 3, materialId: CAP, quantity: 12 });
    expect(quotes.saveVersion.mock.calls[0][3]).toBe('NEW_VERSION');
    const write = quotes.saveVersion.mock.calls[0][4];
    expect(write.lines[0].quantity).toBe(12);
    expect(write.lines[0].id).not.toBe('line-1');
  });

  it('TC-QUO-06: sửa phiên bản cũ trả 409, không ghi', async () => {
    const { service, quotes } = setup(version('SUPERSEDED', 1), { currentVersion: 2 });
    await expect(
      service.updateLine(seller, QUOTE_ID, '1', 'line-1', { revision: 3, materialId: CAP, quantity: 1 }),
    ).rejects.toMatchObject({ statusCode: 409, message: 'Phiên bản cũ chỉ đọc.' });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('revision cũ: 409, không ghi', async () => {
    const { service, quotes } = setup(version('DRAFT'));
    await expect(service.recalculate(seller, QUOTE_ID, '1', { revision: 2 })).rejects.toMatchObject({ code: 'STALE_VERSION' });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('không có crm.quote.write: 403', async () => {
    const { service } = setup(version('DRAFT'));
    await expect(service.recalculate({ ...seller, canWriteQuote: false }, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it('TC-QUO-08: không vượt ngưỡng thì duyệt thẳng, không tạo phiên Quy trình', async () => {
    const { service, quotes, links } = setup(version('DRAFT', 1, [quoteLine({ discountPercent: 3, lineAmount: 9_700_000, estCost: 8_000_000 })]));
    await service.submit(seller, QUOTE_ID, '1', { revision: 3 });
    expect(quotes.submit.mock.calls[0][3]).toMatchObject({ outcome: 'APPROVED', procedure: null, approvalRequested: null });
    expect(links.start).not.toHaveBeenCalled();
  });

  it('TC-INT-01: vượt ngưỡng, cấu hình Quy trình: Chờ duyệt, tạo liên kết và gọi tạo phiên', async () => {
    const { service, quotes, links } = setup(
      version('DRAFT', 1, [quoteLine({ discountPercent: 12, grossAmount: 10_000_000, lineAmount: 8_800_000, estCost: 7_000_000 })]),
      { binding: { mode: 'PROCEDURE', procedureDefinitionId: 'def-1' } },
    );
    await service.submit(seller, QUOTE_ID, '1', { revision: 3 });
    const submission = quotes.submit.mock.calls[0][3];
    expect(submission.outcome).toBe('PENDING');
    expect(submission.procedure).toEqual({ definitionId: 'def-1', title: 'Duyệt báo giá BG2600001 v1 - Công ty A' });
    expect(submission.approvalRequested?.recipientUserIds).toEqual([]);
    expect(submission.reasons.map((reason) => reason.code)).toEqual(['DISCOUNT_OVER_LIMIT']);
    expect(links.start).toHaveBeenCalledWith('t1', 'link-1');
  });

  it('vượt ngưỡng, duyệt trực tiếp: Chờ duyệt, báo cấp trên gần nhất', async () => {
    const { service, quotes, links } = setup(version('DRAFT', 1, [quoteLine({ overridden: true })]));
    await service.submit(seller, QUOTE_ID, '1', { revision: 3 });
    const submission = quotes.submit.mock.calls[0][3];
    expect(submission).toMatchObject({ outcome: 'PENDING', procedure: null });
    expect(submission.approvalRequested?.recipientUserIds).toEqual([TN]);
    expect(links.start).not.toHaveBeenCalled();
  });

  it('vượt ngưỡng, quản trị viên tenant gửi duyệt: duyệt thẳng, vẫn lưu lý do, không báo cấp trên', async () => {
    const { service, quotes, links } = setup(
      version('DRAFT', 1, [quoteLine({ overridden: true })]),
      { binding: { mode: 'PROCEDURE', procedureDefinitionId: 'def-1' } },
    );
    await service.submit({ ...seller, isTenantAdmin: true }, QUOTE_ID, '1', { revision: 3 });
    const submission = quotes.submit.mock.calls[0][3];
    expect(submission).toMatchObject({
      outcome: 'APPROVED',
      procedure: null,
      approvalRequested: null,
      approvedNote: 'Quản trị viên gửi duyệt, duyệt thẳng',
    });
    expect(submission.reasons.length).toBeGreaterThan(0);
    expect(links.start).not.toHaveBeenCalled();
  });

  it('gửi duyệt báo giá trống hoặc đã gửi: lỗi', async () => {
    await expect(setup(version('DRAFT', 1, [])).service.submit(seller, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({
      code: 'QUOTE_EMPTY',
    });
    await expect(setup(version('PENDING')).service.submit(seller, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('TC-PERM-06: không có crm.quote.approve thì không duyệt được', async () => {
    const { service, quotes } = setup(version('PENDING', 1, undefined, NV1));
    await expect(service.approve(seller, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({ statusCode: 403 });
    expect(quotes.transition).not.toHaveBeenCalled();
  });

  it('không tự duyệt báo giá mình gửi; từ chối phải có lý do', async () => {
    const { service } = setup(version('PENDING', 1, undefined, TN));
    await expect(service.approve(lead, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({ statusCode: 403 });
    const other = setup(version('PENDING', 1, undefined, NV1));
    await expect(other.service.reject(lead, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await other.service.approve(lead, QUOTE_ID, '1', { revision: 3 });
    expect(other.quotes.transition.mock.calls[0][3]).toMatchObject({ from: 'PENDING', to: 'APPROVED', action: 'approve' });
  });

  it('đang duyệt qua Quy trình: không duyệt tay; Quy trình không tạo được phiên thì được duyệt tay', async () => {
    const running = setup(version('PENDING', 1, undefined, NV1), {
      procedure: { id: 'l', status: 'RUNNING', instanceId: 'i', instanceCode: 'HS1', result: null, lastError: null, attempts: 1 },
    });
    await expect(running.service.approve(lead, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({ code: 'QUOTE_IN_PROCEDURE' });
    const failed = setup(version('PENDING', 1, undefined, NV1), {
      procedure: { id: 'l', status: 'FAILED', instanceId: null, instanceCode: null, result: null, lastError: 'x', attempts: 30 },
    });
    await failed.service.approve(lead, QUOTE_ID, '1', { revision: 3 });
    expect(failed.quotes.transition).toHaveBeenCalled();
  });

  it('TC-SM-04: gửi khách khi chưa duyệt, khách chấp nhận khi chưa gửi: 409', async () => {
    await expect(setup(version('DRAFT')).service.send(seller, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({ statusCode: 409 });
    await expect(setup(version('PENDING')).service.accept(seller, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(
      setup(version('SENT')).service.decline(seller, QUOTE_ID, '1', { revision: 3 }),
    ).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
  });

  it('chi tiết hiện tồn khả dụng hiện tại; Kho lỗi thì vẫn xem được', async () => {
    const { service } = setup(version('DRAFT'));
    const detail = await service.get(seller, QUOTE_ID);
    expect(detail.version.lines[0].availableStock).toBe(70);
    expect(detail.approvalCheck).toEqual([]);

    const broken = setup(version('DRAFT'));
    broken.catalog.materials = async () => {
      throw new Error('down');
    };
    await expect(broken.service.get(seller, QUOTE_ID)).resolves.toMatchObject({ version: { lines: [{ availableStock: null }] } });
  });

  it('TC-PL-17: lập báo giá theo nghĩa giai đoạn, không theo mã cứng (luồng có "Chốt"/"Rớt")', async () => {
    const stageOf = (code: string, semantic: 'OPEN' | 'WON' | 'LOST') => ({ id: `s-${code}`, code, name: code, semantic });
    const oppWith = (stageInfo: ReturnType<typeof stageOf>) => ({
      getOpportunity: jest.fn(async () => ({ id: 'o1', customerId: 'c1', ownerUserId: NV1, stage: stageInfo.code, stageInfo })),
    });
    for (const [code, semantic] of [['CLOSED_WON', 'WON'], ['CLOSED_LOST', 'LOST']] as const) {
      const { service, quotes } = setup(version('DRAFT'), { opportunities: oppWith(stageOf(code, semantic)) });
      await expect(service.create(seller, { opportunityId: '50000000-0000-4000-8000-000000000001' })).rejects.toMatchObject({
        code: 'OPPORTUNITY_CLOSED',
      });
      expect(quotes.getQuote).not.toHaveBeenCalled();
    }
    // Mã lạ nhưng nghĩa OPEN: không bị chặn; mã "WON" nhưng nghĩa OPEN cũng không bị chặn.
    for (const code of ['PROPOSAL', 'WON']) {
      const { service } = setup(version('DRAFT'), { opportunities: oppWith(stageOf(code, 'OPEN')) });
      await expect(service.create(seller, { opportunityId: '50000000-0000-4000-8000-000000000001' })).resolves.toBeDefined();
    }
  });
});

describe('QuoteService: bảng giá chọn theo phiên bản (A6)', () => {
  const noList = { priceListId: null, priceListCode: null, priceListName: null, priceListStatus: null };
  const customers = { getCustomer: jest.fn(async () => ({ id: 'c1' })) } as unknown as CustomerStore;
  const creator = () => {
    const ctx = setup(version('DRAFT', 1, []));
    // Lập thẳng cho khách: cần đọc khách trong phạm vi.
    (ctx.service as unknown as { customers: CustomerStore }).customers = customers;
    return ctx;
  };

  it('A6.1: lập báo giá không gửi bảng giá: tạo được, bảng giá rỗng', async () => {
    const { service, quotes } = creator();
    await service.create(seller, { customerId: '50000000-0000-4000-8000-000000000002' });
    expect(quotes.createQuote.mock.calls[0][1]).toMatchObject({ priceListId: null });
  });

  it('A6.1, A6.3-A6.5: lập báo giá có bảng giá: kiểm id, tồn tại, đang bật và còn hiệu lực hôm nay', async () => {
    const { service, quotes } = creator();
    await service.create(seller, { customerId: '50000000-0000-4000-8000-000000000002', priceListId: PL2.toUpperCase() });
    expect(quotes.createQuote.mock.calls[0][1]).toMatchObject({ priceListId: PL2 });
    const request = (priceListId: string) => service.create(seller, { customerId: '50000000-0000-4000-8000-000000000002', priceListId });
    await expect(request('khong-phai-id')).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REFERENCE' });
    await expect(request(PL_MISSING)).rejects.toMatchObject({ statusCode: 400, code: 'PRICE_LIST_NOT_FOUND' });
    await expect(request(PL_OFF)).rejects.toMatchObject({ statusCode: 400, code: 'PRICE_LIST_NOT_EFFECTIVE' });
    // Hôm nay (27/10/2026) bảng nửa đầu năm đã hết hiệu lực.
    await expect(request(PL_H1)).rejects.toMatchObject({ statusCode: 400, code: 'PRICE_LIST_NOT_EFFECTIVE' });
    expect(quotes.createQuote).toHaveBeenCalledTimes(1);
  });

  it('A6.2: chưa chọn bảng giá thì không thêm được dòng (thêm một dòng, thêm lô)', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, [], null, noList));
    await expect(service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: CAP, quantity: 1 })).rejects.toMatchObject({
      statusCode: 400,
      code: 'PRICE_LIST_REQUIRED',
      message: 'Vui lòng chọn bảng giá trước khi thêm dòng hàng.',
    });
    await expect(service.addLines(seller, QUOTE_ID, '1', { revision: 3, lines: [{ materialId: CAP, quantity: 1 }] })).rejects.toMatchObject({
      code: 'PRICE_LIST_REQUIRED',
    });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('A6.6: chọn bảng rồi thêm dòng: giá theo bảng đã chọn', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, [], null, { priceListId: PL2 }));
    await service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: CAP, quantity: 2 });
    const write = quotes.saveVersion.mock.calls[0][4];
    expect(write.priceListId).toBe(PL2);
    expect(write.lines[0]).toMatchObject({ listPrice: 1_200_000, vatRate: 8, priceReferenceCode: 'BG-120', priceSource: 'GROUP_LIST' });
    expect(pricing.priceListsForPricing).toHaveBeenLastCalledWith('t1', '2026-10-27', PL2, [CAP]);
  });

  it('A6.7: đổi bảng giá khi đã có dòng: tính lại mọi dòng, dòng ghi đè giữ ghi đè', async () => {
    const lines = [
      quoteLine({ id: 'line-1', lineNo: 1 }),
      quoteLine({ id: 'line-2', lineNo: 2, overrideUnitPrice: 700_000, overridden: true }),
      quoteLine({ id: 'line-3', lineNo: 3, overrideDiscountPercent: 5, overridden: true }),
    ];
    const { service, quotes } = setup(version('DRAFT', 1, lines));
    await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL2 });
    const write = quotes.saveVersion.mock.calls[0][4];
    expect(quotes.saveVersion.mock.calls[0][3]).toBe('IN_PLACE');
    expect(write.priceListId).toBe(PL2);
    expect(write.lines.map((line) => [line.listPrice, line.overrideUnitPrice, line.overrideDiscountPercent, line.unitPrice])).toEqual([
      [1_200_000, null, null, 1_200_000],
      [1_200_000, 700_000, null, 700_000],
      [1_200_000, null, 5, 1_140_000],
    ]);
  });

  it('A6.8: đổi sang bảng thiếu một mặt hàng đang có: PRICE_NOT_FOUND kèm số dòng, không lưu', async () => {
    const lines = [quoteLine({ id: 'line-1', lineNo: 1 }), quoteLine({ id: 'line-2', lineNo: 2, materialId: BT, unit: 'Gói', materialKind: 'SERVICE' })];
    const { service, quotes } = setup(version('DRAFT', 1, lines));
    await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL2 })).rejects.toMatchObject({
      statusCode: 400,
      code: 'PRICE_NOT_FOUND',
      details: { line: 2 },
    });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('A6.9: bỏ chọn bảng giá khi đã có dòng: PRICE_LIST_REQUIRED; chưa có dòng thì bỏ được', async () => {
    const { service, quotes } = setup(version('DRAFT'));
    await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: null })).rejects.toMatchObject({
      code: 'PRICE_LIST_REQUIRED',
    });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
    const empty = setup(version('DRAFT', 1, []));
    await empty.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: null });
    expect(empty.quotes.saveVersion.mock.calls[0][4].priceListId).toBeNull();
  });

  it('A6.10: đổi ngày tính giá làm bảng đã chọn hết hiệu lực: PRICE_LIST_NOT_EFFECTIVE', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, undefined, null, { priceListId: PL_H1, priceDate: '2026-06-01' }));
    await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceDate: '2026-07-15' })).rejects.toMatchObject({
      code: 'PRICE_LIST_NOT_EFFECTIVE',
    });
    // Chọn bảng mới được kiểm tại ngày tính giá gửi cùng request.
    await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceDate: '2026-03-01' });
    expect(quotes.saveVersion.mock.calls[0][4]).toMatchObject({ priceDate: '2026-03-01', priceListId: PL_H1 });
    expect(quotes.saveVersion.mock.calls[0][4].lines[0].listPrice).toBe(950_000);
    const later = setup(version('DRAFT', 1, [], null, { priceDate: '2026-07-15' }));
    await expect(later.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL_H1 })).rejects.toMatchObject({
      code: 'PRICE_LIST_NOT_EFFECTIVE',
    });
  });

  it('A6.11: phiên bản mới mang bảng giá; đổi bảng khi sửa bản đã duyệt chỉ ghi vào phiên bản mới', async () => {
    const revised = setup(version('APPROVED'));
    await revised.service.revise(seller, QUOTE_ID, '1', { revision: 3 });
    expect(revised.quotes.saveVersion.mock.calls[0][3]).toBe('NEW_VERSION');
    expect(revised.quotes.saveVersion.mock.calls[0][4].priceListId).toBe(PL);

    const changed = setup(version('SENT'));
    await changed.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL2 });
    expect(changed.quotes.saveVersion.mock.calls[0][3]).toBe('NEW_VERSION');
    expect(changed.quotes.saveVersion.mock.calls[0][4]).toMatchObject({ priceListId: PL2, lines: [{ listPrice: 1_200_000 }] });
  });

  it('A6.13: báo giá chờ duyệt hoặc khách đã chấp nhận: không đổi được bảng giá (409)', async () => {
    for (const status of ['PENDING', 'ACCEPTED'] as const) {
      const { service, quotes } = setup(version(status));
      await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL2 })).rejects.toMatchObject({
        statusCode: 409,
      });
      expect(quotes.saveVersion).not.toHaveBeenCalled();
    }
  });

  it('A6.14: đổi bảng giá với revision cũ: 409 STALE_VERSION', async () => {
    const { service, quotes } = setup(version('DRAFT'));
    await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 2, priceListId: PL2 })).rejects.toMatchObject({
      statusCode: 409,
      code: 'STALE_VERSION',
    });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('A6.15: bảng đã chọn bị tắt sau khi lập báo giá: sửa bản nháp báo PRICE_LIST_NOT_EFFECTIVE; báo giá trống vẫn sửa được', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, undefined, null, { priceListId: PL_OFF, priceListStatus: 'INACTIVE' }));
    await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, note: 'Ghi chú' })).rejects.toMatchObject({
      code: 'PRICE_LIST_NOT_EFFECTIVE',
    });
    await expect(service.recalculate(seller, QUOTE_ID, '1', { revision: 3 })).rejects.toMatchObject({ code: 'PRICE_LIST_NOT_EFFECTIVE' });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
    // Chuyển sang bảng còn áp dụng thì sửa tiếp được.
    await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL });
    expect(quotes.saveVersion.mock.calls[0][4].priceListId).toBe(PL);
    const empty = setup(version('DRAFT', 1, [], null, { priceListId: PL_OFF }));
    await empty.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, note: 'Ghi chú' });
    expect(empty.quotes.saveVersion).toHaveBeenCalled();
  });

  it('A6.16: danh mục chọn mặt hàng khi chưa chọn bảng giá: rỗng, không đọc bảng giá', async () => {
    const { service } = setup(version('DRAFT', 1, [], null, noList));
    (pricing.pricedMaterials as jest.Mock).mockClear();
    await expect(service.catalogMaterials(seller, { quoteId: QUOTE_ID, versionNo: '1' })).resolves.toEqual({ items: [], nextCursor: null });
    expect(pricing.pricedMaterials).not.toHaveBeenCalled();
  });
});

describe('QuoteService: thuế suất sửa tay ở dòng', () => {
  it('thêm dòng có thuế suất sửa tay: lưu và tính thuế theo thuế suất đó, không đánh dấu ghi đè giá', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, []));
    await service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: CAP, quantity: 1, overrideVatRate: 5 });
    expect(quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ overrideVatRate: 5, vatRate: 5, overridden: false });
    await service.addLines(seller, QUOTE_ID, '1', { revision: 3, lines: [{ materialId: CAP, quantity: 1, overrideVatRate: 0 }] });
    expect(quotes.saveVersion.mock.calls[1][4].lines[0]).toMatchObject({ overrideVatRate: 0, vatRate: 0, vatAmount: 0 });
  });

  it('sửa dòng: gửi số thì đặt, gửi rỗng thì bỏ, không gửi thì giữ', async () => {
    const lines = [quoteLine({ id: 'line-1', lineNo: 1, overrideVatRate: 8 })];
    const kept = setup(version('DRAFT', 1, lines));
    await kept.service.updateLine(seller, QUOTE_ID, '1', 'line-1', { revision: 3, materialId: CAP, quantity: 3 });
    expect(kept.quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ quantity: 3, overrideVatRate: 8, vatRate: 8 });

    const cleared = setup(version('DRAFT', 1, lines));
    await cleared.service.updateLine(seller, QUOTE_ID, '1', 'line-1', { revision: 3, materialId: CAP, quantity: 10, overrideVatRate: null });
    expect(cleared.quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ overrideVatRate: null, vatRate: 10 });

    const changed = setup(version('DRAFT', 1, lines));
    await changed.service.updateLine(seller, QUOTE_ID, '1', 'line-1', { revision: 3, materialId: CAP, quantity: 10, overrideVatRate: '5.5' as never });
    expect(changed.quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ overrideVatRate: 5.5, vatRate: 5.5 });
  });

  it.each([-1, 101, 8.125, 'abc'])('thuế suất sửa tay %p: 400 INVALID_NUMBER, không lưu', async (overrideVatRate) => {
    const { service, quotes } = setup(version('DRAFT', 1, [quoteLine({ id: 'line-1', lineNo: 1 })]));
    await expect(
      service.updateLine(seller, QUOTE_ID, '1', 'line-1', { revision: 3, overrideVatRate } as never),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_NUMBER' });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('phiên bản mới, tính lại, đổi bảng giá đều giữ thuế suất sửa tay', async () => {
    const lines = [quoteLine({ id: 'line-1', lineNo: 1, overrideVatRate: 5 })];
    const revised = setup(version('APPROVED', 1, lines));
    await revised.service.revise(seller, QUOTE_ID, '1', { revision: 3 });
    expect(revised.quotes.saveVersion.mock.calls[0][3]).toBe('NEW_VERSION');
    const newLine = revised.quotes.saveVersion.mock.calls[0][4].lines[0];
    expect(newLine).toMatchObject({ overrideVatRate: 5, vatRate: 5 });
    expect(newLine.id).not.toBe('line-1');

    const recalculated = setup(version('DRAFT', 1, lines));
    await recalculated.service.recalculate(seller, QUOTE_ID, '1', { revision: 3 });
    expect(recalculated.quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ overrideVatRate: 5, vatRate: 5 });

    const switched = setup(version('DRAFT', 1, lines));
    await switched.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, priceListId: PL2 });
    expect(switched.quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({ listPrice: 1_200_000, overrideVatRate: 5, vatRate: 5 });
  });
});

describe('QuoteService.remove: xoá báo giá Nháp hoặc Chờ duyệt', () => {
  const removable = (links: { id: string; instanceId: string | null; previousStatus: string }[] = []) => {
    const ctx = setup(version('PENDING'));
    const quotes = ctx.quotes as unknown as Record<string, jest.Mock>;
    quotes['prepareDelete'] = jest.fn(async () => ({ code: 'BG2600001', links }));
    quotes['reopenDeletionLinks'] = jest.fn(async () => undefined);
    quotes['deleteQuote'] = jest.fn(async () => undefined);
    const links_ = ctx.links as unknown as Record<string, jest.Mock>;
    links_['cancel'] = jest.fn(async () => 'cancelled');
    return { ...ctx, store: quotes, approval: links_ };
  };

  it('người phụ trách xoá được; đang duyệt qua Quy trình thì huỷ hồ sơ trước rồi xoá', async () => {
    const { service, store, approval } = removable([{ id: 'link-1', instanceId: 'inst-1', previousStatus: 'RUNNING' }, { id: 'link-2', instanceId: null, previousStatus: 'FAILED' }]);
    await expect(service.remove(seller, QUOTE_ID)).rejects.toMatchObject({ statusCode: 403 });
    await service.remove({ ...seller, canDeleteQuote: true }, QUOTE_ID);
    expect(approval['cancel']).toHaveBeenCalledTimes(1);
    expect(approval['cancel']).toHaveBeenCalledWith('t1', 'inst-1', expect.objectContaining({ reason: expect.stringContaining('đã bị xoá'), actorUserId: NV1 }));
    expect(store['deleteQuote']).toHaveBeenCalledWith('t1', QUOTE_ID, NV1, expect.stringContaining('đã bị xoá'));
    expect(store['reopenDeletionLinks']).not.toHaveBeenCalled();
  });

  it('không phải người phụ trách, không có quyền quản trị bán hàng: 403, không đụng dữ liệu', async () => {
    const { service, store } = removable();
    await expect(service.remove({ ...lead, canDeleteQuote: true }, QUOTE_ID)).rejects.toMatchObject({ statusCode: 403 });
    expect(store['prepareDelete']).not.toHaveBeenCalled();
  });

  it('quản trị bán hàng xoá được báo giá của người khác', async () => {
    const { service, store } = removable();
    await service.remove({ ...lead, canWriteQuote: false, canManage: true, canDeleteQuote: true }, QUOTE_ID);
    expect(store['deleteQuote']).toHaveBeenCalled();
  });

  it('không có quyền lập báo giá: 403', async () => {
    const { service } = removable();
    await expect(service.remove({ ...seller, canDeleteQuote: true, canWriteQuote: false }, QUOTE_ID)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('hồ sơ Quy trình vừa duyệt xong: 409, mở lại liên kết, không xoá', async () => {
    const plan = [{ id: 'link-1', instanceId: 'inst-1', previousStatus: 'RUNNING' }];
    const { service, store, approval } = removable(plan);
    approval['cancel'].mockResolvedValue('finished');
    await expect(service.remove({ ...seller, canDeleteQuote: true }, QUOTE_ID)).rejects.toMatchObject({ code: 'QUOTE_PROCEDURE_FINISHED' });
    expect(store['reopenDeletionLinks']).toHaveBeenCalledWith('t1', plan);
    expect(store['deleteQuote']).not.toHaveBeenCalled();
  });

  it('xoá lỗi sau khi đã huỷ hồ sơ: mở lại liên kết để đối soát áp kết quả huỷ', async () => {
    const plan = [{ id: 'link-1', instanceId: 'inst-1', previousStatus: 'RUNNING' }];
    const { service, store } = removable(plan);
    store['deleteQuote'].mockRejectedValue(new Error('db'));
    await expect(service.remove({ ...seller, canDeleteQuote: true }, QUOTE_ID)).rejects.toThrow('db');
    expect(store['reopenDeletionLinks']).toHaveBeenCalledWith('t1', plan);
  });
});

describe('QuoteService: dòng tự do (không có trong danh mục Kho)', () => {
  const FREE = { revision: 3, freeName: '  Công lắp\u0000 đặt  ', unit: 'Gói', quantity: 2, overrideUnitPrice: 1_500_000 };

  it('thêm dòng tự do: mã giả riêng, loại SERVICE, giá bán là giá nhập, không giá vốn, không ghi đè, không gọi Kho', async () => {
    const { service, quotes, catalog: kho } = setup(version('DRAFT', 1, []));
    await service.addLine(seller, QUOTE_ID, '1', FREE);
    const line = quotes.saveVersion.mock.calls[0][4].lines[0];
    expect(line.materialId).toMatch(/^00000000-0000-4000-8000-[0-9a-f]{12}$/);
    expect(line).toMatchObject({
      materialCode: '',
      materialName: 'Công lắp đặt',
      materialKind: 'SERVICE',
      unit: 'Gói',
      quantity: 2,
      priceSource: 'MANUAL',
      listPrice: 1_500_000,
      unitPrice: 1_500_000,
      discountPercent: 0,
      lineAmount: 3_000_000,
      vatRate: 10,
      estUnitCost: null,
      estCost: 0,
      margin: null,
      overridden: false,
    });
    expect(kho.calls).toBe(0);
    // Chỉ có dòng tự do: không có doanh thu có giá vốn nên biên rỗng, không báo lỗi.
    expect(quotes.saveVersion.mock.calls[0][4].totals).toMatchObject({ netAmount: 3_000_000, profit: 0, marginPercent: null });
  });

  it('dòng tự do cạnh dòng Kho: doanh thu dòng tự do không vào lợi nhuận, biên chỉ tính dòng có giá vốn', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, []));
    await service.addLines(seller, QUOTE_ID, '1', {
      revision: 3,
      lines: [{ materialId: CAP, quantity: 10 }, { ...FREE, revision: undefined } as never],
    });
    const write = quotes.saveVersion.mock.calls[0][4];
    // Cáp: 10 triệu, giá vốn 8 triệu (biên 20%); dòng tự do 3 triệu không tính.
    expect(write.totals).toMatchObject({ netAmount: 13_000_000, estCost: 8_000_000, profit: 2_000_000, marginPercent: 20 });
  });

  it('dòng tự do thiếu tên, đơn vị, đơn giá hoặc có chiết khấu: 400, không lưu', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, []));
    await expect(service.addLine(seller, QUOTE_ID, '1', { ...FREE, freeName: '   ' })).rejects.toMatchObject({ statusCode: 400, code: 'REQUIRED' });
    await expect(service.addLine(seller, QUOTE_ID, '1', { ...FREE, unit: '' })).rejects.toMatchObject({ code: 'UNIT_REQUIRED' });
    await expect(service.addLine(seller, QUOTE_ID, '1', { ...FREE, overrideUnitPrice: undefined })).rejects.toMatchObject({ code: 'PRICE_REQUIRED' });
    await expect(service.addLine(seller, QUOTE_ID, '1', { ...FREE, overrideDiscountPercent: 5 })).rejects.toMatchObject({ code: 'LINE_DISCOUNT_NOT_ALLOWED' });
    await expect(service.addLine(seller, QUOTE_ID, '1', { ...FREE, freeName: 'x'.repeat(301) })).rejects.toMatchObject({ code: 'TOO_LONG' });
    await expect(service.addLine(seller, QUOTE_ID, '1', { ...FREE, overrideUnitPrice: -1 })).rejects.toMatchObject({ code: 'INVALID_NUMBER' });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('không giả mã dòng tự do qua materialId: Kho không có thì 400', async () => {
    const { service } = setup(version('DRAFT', 1, []));
    await expect(
      service.addLine(seller, QUOTE_ID, '1', { revision: 3, materialId: '00000000-0000-4000-8000-000000000abc', quantity: 1 }),
    ).rejects.toMatchObject({ code: 'MATERIAL_NOT_FOUND' });
  });

  it('sửa dòng tự do: đổi tên, đơn vị, số lượng, đơn giá, thuế; giữ mã giả; phiên bản mới giữ mã giả, đổi id dòng', async () => {
    const free = quoteLine({
      id: 'free-1',
      materialId: '00000000-0000-4000-8000-0000000000aa',
      materialCode: '',
      materialName: 'Công lắp đặt',
      materialKind: 'SERVICE',
      unit: 'Gói',
      quantity: 2,
      priceSource: 'MANUAL',
      overrideUnitPrice: 1_500_000,
      estUnitCost: null,
      margin: null,
    });
    const edited = setup(version('DRAFT', 1, [free]));
    await edited.service.updateLine(seller, QUOTE_ID, '1', 'free-1', {
      revision: 3,
      materialId: free.materialId,
      freeName: 'Công lắp đặt tại chỗ',
      quantity: 3,
      overrideUnitPrice: 2_000_000,
      overrideVatRate: 8,
    });
    expect(edited.quotes.saveVersion.mock.calls[0][4].lines[0]).toMatchObject({
      id: 'free-1',
      materialId: free.materialId,
      materialName: 'Công lắp đặt tại chỗ',
      quantity: 3,
      unitPrice: 2_000_000,
      lineAmount: 6_000_000,
      vatRate: 8,
      margin: null,
    });
    const revised = setup(version('APPROVED', 1, [free]));
    await revised.service.revise(seller, QUOTE_ID, '1', { revision: 3 });
    const copy = revised.quotes.saveVersion.mock.calls[0][4].lines[0];
    expect(copy.materialId).toBe(free.materialId);
    expect(copy.id).not.toBe('free-1');
    expect(copy).toMatchObject({ unitPrice: 1_500_000, margin: null, estUnitCost: null });
  });

  it('duyệt: dòng tự do không kéo lý do "có ghi đè giá" hay "chưa có giá vốn"', async () => {
    const free = quoteLine({
      id: 'free-1',
      materialId: '00000000-0000-4000-8000-0000000000aa',
      materialCode: '',
      materialName: 'Công lắp đặt',
      materialKind: 'SERVICE',
      priceSource: 'MANUAL',
      overrideUnitPrice: 1_500_000,
      overridden: false,
      estUnitCost: null,
      margin: null,
      lineAmount: 15_000_000,
    });
    const { service, quotes } = setup(version('DRAFT', 1, [free], null, { totals: { ...version('DRAFT', 1, []).totals, netAmount: 15_000_000, marginPercent: null } }));
    await service.submit(seller, QUOTE_ID, '1', { revision: 3 });
    // Không vượt ngưỡng nào: duyệt thẳng (biên rỗng vì chỉ có dòng tự do, không báo "không xác định biên").
    expect(quotes.submit.mock.calls[0][3]).toMatchObject({ outcome: 'APPROVED', reasons: [] });
  });
});

describe('QuoteService: cột thêm nhanh của bảng dòng hàng', () => {
  const line1 = quoteLine({ id: 'line-1', lineNo: 1 });
  const line2 = quoteLine({ id: 'line-2', lineNo: 2 });

  it('thêm cột và nhập ô: lưu cột (id, tên, kiểu, hiện), giá trị theo id dòng; ô trống bị bỏ', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, [line1, line2]));
    await service.updateVersion(seller, QUOTE_ID, '1', {
      revision: 3,
      lineColumns: [
        { id: 'abcd1234', label: '  Bảo hành ', type: 'TEXT' },
        { id: 'efgh5678', label: 'Chiết khấu thêm', type: 'MONEY', visible: false },
      ],
      lineCells: { 'line-1': { abcd1234: '12 tháng', efgh5678: 500_000 }, 'line-2': { abcd1234: '   ' } },
    });
    const form = quotes.saveVersion.mock.calls[0][4].form;
    expect(form.lineColumns).toEqual([
      { id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true },
      { id: 'efgh5678', label: 'Chiết khấu thêm', type: 'MONEY', visible: false },
    ]);
    expect(form.lineValues).toEqual({ 'line-1': { abcd1234: '12 tháng', efgh5678: 500_000 } });
  });

  it('kiểm: tối đa 10 cột, tên không trùng, không trùng cột chuẩn, kiểu, giá trị đúng kiểu, dòng và cột phải có', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, [line1]));
    const patch = (extra: object) => service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, ...extra } as never);
    const cols = Array.from({ length: 11 }, (_, index) => ({ label: `Cột ${index}` }));
    await expect(patch({ lineColumns: cols })).rejects.toMatchObject({ code: 'LINE_COLUMN_LIMIT' });
    await expect(patch({ lineColumns: [{ label: 'Ghi chú' }, { label: ' ghi  CHÚ ' }] })).rejects.toMatchObject({ code: 'LINE_COLUMN_DUPLICATE' });
    await expect(patch({ lineColumns: [{ label: 'đơn giá' }] })).rejects.toMatchObject({ code: 'LINE_COLUMN_RESERVED' });
    await expect(patch({ lineColumns: [{ label: 'x'.repeat(101) }] })).rejects.toMatchObject({ code: 'LINE_COLUMN_INVALID' });
    await expect(patch({ lineColumns: [{ label: 'Ghi chú', type: 'BOOLEAN' }] })).rejects.toMatchObject({ code: 'LINE_COLUMN_INVALID' });
    await expect(patch({ lineColumns: [{ id: 'abcd1234', label: 'Số', type: 'NUMBER' }], lineCells: { 'line-1': { abcd1234: 'abc' } } })).rejects.toMatchObject({
      code: 'LINE_CELL_INVALID',
    });
    await expect(patch({ lineColumns: [{ id: 'abcd1234', label: 'Ngày', type: 'DATE' }], lineCells: { 'line-1': { abcd1234: '2026-02-31' } } })).rejects.toMatchObject({
      code: 'LINE_CELL_INVALID',
    });
    await expect(patch({ lineColumns: [{ id: 'abcd1234', label: 'Ngày', type: 'DATE' }], lineCells: { 'dong-la': { abcd1234: '2026-02-01' } } })).rejects.toMatchObject({
      code: 'LINE_CELL_INVALID',
    });
    await expect(patch({ lineColumns: [{ id: 'abcd1234', label: 'Ngày', type: 'DATE' }], lineCells: { 'line-1': { zzzz9999: 'x' } } })).rejects.toMatchObject({
      code: 'LINE_CELL_INVALID',
    });
    await expect(patch({ lineColumns: [{ id: 'abcd1234', label: 'Ghi chú' }], lineCells: { 'line-1': { abcd1234: 'x'.repeat(1001) } } })).rejects.toMatchObject({
      code: 'LINE_CELL_INVALID',
    });
    expect(quotes.saveVersion).not.toHaveBeenCalled();
  });

  it('ký tự điều khiển bị loại khỏi tên cột và giá trị', async () => {
    const { service, quotes } = setup(version('DRAFT', 1, [line1]));
    await service.updateVersion(seller, QUOTE_ID, '1', {
      revision: 3,
      lineColumns: [{ id: 'abcd1234', label: 'Ghi\u0000 chú\u0007' }],
      lineCells: { 'line-1': { abcd1234: 'a\u0000b' } },
    });
    const form = quotes.saveVersion.mock.calls[0][4].form;
    expect(form.lineColumns[0].label).toBe('Ghi chú');
    expect(form.lineValues).toEqual({ 'line-1': { abcd1234: 'ab' } });
  });

  it('xoá dòng gỡ ô của dòng; bỏ cột gỡ ô của cột; đổi kiểu cột bỏ ô cũ', async () => {
    const withCells = (): QuoteVersion => {
      const base = version('DRAFT', 1, [
        { ...line1, extraValues: { abcd1234: 'A', efgh5678: 5 } },
        { ...line2, extraValues: { abcd1234: 'B' } },
      ]);
      return {
        ...base,
        form: {
          ...base.form,
          lineColumns: [
            { id: 'abcd1234', label: 'Ghi chú', type: 'TEXT', visible: true },
            { id: 'efgh5678', label: 'Số máy', type: 'NUMBER', visible: true },
          ],
        },
      };
    };
    const removed = setup(withCells());
    await removed.service.removeLine(seller, QUOTE_ID, '1', 'line-1', 3);
    expect(removed.quotes.saveVersion.mock.calls[0][4].form.lineValues).toEqual({ 'line-2': { abcd1234: 'B' } });

    const dropped = setup(withCells());
    await dropped.service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineColumns: [{ id: 'abcd1234', label: 'Ghi chú' }] });
    expect(dropped.quotes.saveVersion.mock.calls[0][4].form.lineValues).toEqual({ 'line-1': { abcd1234: 'A' }, 'line-2': { abcd1234: 'B' } });

    const retyped = setup(withCells());
    await retyped.service.updateVersion(seller, QUOTE_ID, '1', {
      revision: 3,
      lineColumns: [
        { id: 'abcd1234', label: 'Ghi chú', type: 'DATE' },
        { id: 'efgh5678', label: 'Số máy', type: 'NUMBER' },
      ],
    });
    expect(retyped.quotes.saveVersion.mock.calls[0][4].form.lineValues).toEqual({ 'line-1': { efgh5678: 5 } });
  });

  it('phiên bản mới mang cột và ô theo id dòng mới; sửa dòng khác không làm mất ô', async () => {
    const base = version('APPROVED', 1, [{ ...line1, extraValues: { abcd1234: 'A' } }, line2]);
    const current: QuoteVersion = { ...base, form: { ...base.form, lineColumns: [{ id: 'abcd1234', label: 'Ghi chú', type: 'TEXT', visible: true }] } };
    const { service, quotes } = setup(current);
    await service.revise(seller, QUOTE_ID, '1', { revision: 3 });
    const write = quotes.saveVersion.mock.calls[0][4];
    expect(write.form.lineColumns).toHaveLength(1);
    expect(write.form.lineValues).toEqual({ [write.lines[0].id]: { abcd1234: 'A' } });
    expect(write.lines[0].id).not.toBe('line-1');
  });

  it('thứ tự cột: gửi mảng std:<khoá> và id cột; mã lạ, trùng bị bỏ, cột thiếu thêm vào cuối; null về mặc định; không gửi giữ nguyên', async () => {
    const base = version('DRAFT', 1, [line1]);
    const current: QuoteVersion = { ...base, form: { ...base.form, lineColumns: [{ id: 'abcd1234', label: 'Ghi chú', type: 'TEXT', visible: true }] } };
    const { service, quotes } = setup(current);
    await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineColumnOrder: ['std:material', 'abcd1234', 'std:material', 'std:khong-co', 'zzzz', 'std:lineNo'] });
    const form = quotes.saveVersion.mock.calls[0][4].form;
    expect(form.lineOrder.slice(0, 3)).toEqual(['std:material', 'abcd1234', 'std:lineNo']);
    expect(form.lineOrder).toHaveLength(14);
    expect(new Set(form.lineOrder).size).toBe(14);
    expect(form.lineOrder.at(-1)).toBe('std:margin');
    await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineColumnOrder: null });
    expect(quotes.saveVersion.mock.calls[1][4].form.lineOrder.slice(0, 2)).toEqual(['std:lineNo', 'std:material']);
    expect(quotes.saveVersion.mock.calls[1][4].form.lineOrder.at(-1)).toBe('abcd1234');
    await expect(service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, lineColumnOrder: 'x' as never })).rejects.toMatchObject({ code: 'LINE_ORDER_INVALID' });
    // Thêm cột kèm id và vị trí trong cùng một lần lưu (chèn sau cột "Mặt hàng").
    await service.updateVersion(seller, QUOTE_ID, '1', {
      revision: 3,
      lineColumns: [{ id: 'abcd1234', label: 'Ghi chú' }, { id: 'newc0001', label: 'Bảo hành' }],
      lineColumnOrder: ['std:lineNo', 'std:material', 'newc0001'],
    });
    expect(quotes.saveVersion.mock.calls[2][4].form.lineOrder.slice(0, 4)).toEqual(['std:lineNo', 'std:material', 'newc0001', 'std:quantity']);
  });

  it('không gửi lineColumns, lineCells: giữ nguyên cột và ô', async () => {
    const base = version('DRAFT', 1, [{ ...line1, extraValues: { abcd1234: 'A' } }]);
    const current: QuoteVersion = { ...base, form: { ...base.form, lineColumns: [{ id: 'abcd1234', label: 'Ghi chú', type: 'TEXT', visible: true }] } };
    const { service, quotes } = setup(current);
    await service.updateVersion(seller, QUOTE_ID, '1', { revision: 3, note: 'x' });
    const form = quotes.saveVersion.mock.calls[0][4].form;
    expect(form.lineColumns).toHaveLength(1);
    expect(form.lineValues).toEqual({ 'line-1': { abcd1234: 'A' } });
  });
});

describe('QuoteService: người lập báo giá không có quyền xem giá vốn (crm.quote.write không gồm crm.quote.cost.read)', () => {
  // Biên 5% (giá bán 10.000.000, giá vốn 9.500.000) thấp hơn mức tối thiểu 10%: vượt ngưỡng vì biên, không vì chiết khấu.
  const lowMargin = () => version('DRAFT', 1, [quoteLine({ lineAmount: 10_000_000, estUnitCost: 950_000, estCost: 9_500_000, margin: 5 })]);

  it('chi tiết: giá vốn, lợi nhuận, biên bị ẩn (costHidden); người duyệt và quản trị bán hàng vẫn thấy', async () => {
    const { service } = setup(lowMargin());
    const hidden = await service.get(seller, QUOTE_ID);
    expect(hidden.version.costHidden).toBe(true);
    expect(hidden.version.totals).toMatchObject({ estCost: 0, profit: 0, marginPercent: null });
    expect(hidden.version.lines[0]).toMatchObject({ estUnitCost: null, estCost: 0, margin: null });
    for (const viewer of [lead, { ...seller, canManage: true }, { ...seller, canViewQuoteCost: true }, { ...seller, isTenantAdmin: true }]) {
      const shown = await service.get(viewer, QUOTE_ID);
      expect(shown.version.costHidden).toBeUndefined();
      expect(shown.version.totals).toMatchObject({ estCost: 9_500_000, marginPercent: 5 });
    }
  });

  it('báo trước lý do cần duyệt vẫn có cho người không có quyền, nhưng chữ về biên, giá vốn bị che (số thật không rời server)', async () => {
    const { service } = setup(lowMargin());
    const hidden = (await service.get(seller, QUOTE_ID)).approvalCheck;
    expect(hidden?.map((reason) => reason.code)).toEqual(['MARGIN_BELOW_MIN']);
    expect(JSON.stringify(hidden)).not.toMatch(/\d+(,\d+)?\s?%/);
    const shown = (await service.get(lead, QUOTE_ID)).approvalCheck;
    expect(shown?.[0]?.message).toContain('5%');
  });

  it('gửi duyệt dùng biên đã lưu, không phụ thuộc người gửi có thấy giá vốn hay không: cùng lý do cho người có và không có quyền', async () => {
    const asSeller = setup(lowMargin());
    await asSeller.service.submit(seller, QUOTE_ID, '1', { revision: 3 });
    const asManager = setup(lowMargin());
    await asManager.service.submit({ ...seller, canManage: true, canViewQuoteCost: true }, QUOTE_ID, '1', { revision: 3 });
    const bySeller = asSeller.quotes.submit.mock.calls[0][3];
    const byManager = asManager.quotes.submit.mock.calls[0][3];
    expect(bySeller.outcome).toBe('PENDING');
    expect(bySeller.reasons.map((reason) => reason.code)).toEqual(['MARGIN_BELOW_MIN']);
    expect(bySeller.reasons).toEqual(byManager.reasons);
  });

  it('thông báo và tóm tắt gửi người khác không mang số biên, giá vốn', async () => {
    const { service, quotes } = setup(lowMargin());
    await service.submit(seller, QUOTE_ID, '1', { revision: 3 });
    const requested = quotes.submit.mock.calls[0][3].approvalRequested;
    expect(requested?.reasons).toEqual(['Biên lợi nhuận dưới mức tối thiểu (xem chi tiết trên báo giá).']);
    expect(requested?.summary).toContain('Biên lợi nhuận dưới mức tối thiểu');
    expect(`${requested?.summary} ${requested?.reasons.join(' ')}`).not.toMatch(/\d+(,\d+)?\s?%/);
  });

  it('so sánh phiên bản, danh mục hàng: ẩn giá vốn với người không có quyền', async () => {
    const { service } = setup(lowMargin());
    const items = (await service.catalogMaterials(seller, { search: 'ca' })).items;
    expect(items.every((item) => item.avgCost === null)).toBe(true);
    const shown = (await service.catalogMaterials(lead, { search: 'ca' })).items;
    expect(shown.some((item) => item.avgCost === 800_000)).toBe(true);
  });
});

describe('QuoteService.priceHistory: gợi ý giá bán', () => {
  const RECORD: PriceHistoryRecord = {
    source: 'QUOTE', code: 'BG-9', customerName: 'Khách Y', ownerUserId: TN, at: '2026-12-01T00:00:00.000Z',
    quantity: 2, unit: 'Cái', unitPrice: 120, closed: true, orderDiscounted: false,
  };
  function open(current: QuoteVersion, visibility?: QuotePriceHistoryVisibility, options: Parameters<typeof setup>[1] = {}) {
    const form = { priceHistoryVisibility: jest.fn(async () => visibility) } as unknown as QuoteFormStore;
    const built = setup(current, { ...options, form });
    const priceHistory = jest.fn(async (_t: string, query: PriceHistoryQuery) => ({ customer: [RECORD], system: query.system ? [RECORD] : [] }));
    Object.assign(built.quotes, { priceHistory });
    return { ...built, priceHistory };
  }

  it('BE-14: không có quyền 403; ngoài phạm vi 404; không còn Nháp hoặc phiên bản cũ 409; mã hàng sai 400; không tra giá', async () => {
    const { service, quotes, priceHistory } = open(version('DRAFT'));
    await expect(service.priceHistory({ ...seller, canWriteQuote: false }, QUOTE_ID, '1', CAP)).rejects.toMatchObject({ statusCode: 403 });
    for (const materialId of [undefined, 'x', [CAP], `${QUOTE_FREE_LINE_ID_PREFIX}0123456789ab`]) {
      await expect(service.priceHistory(seller, QUOTE_ID, '1', materialId)).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REFERENCE' });
    }
    quotes.loadForEdit.mockResolvedValue(undefined);
    await expect(service.priceHistory(seller, QUOTE_ID, '1', CAP)).rejects.toMatchObject({ statusCode: 404 });
    expect(priceHistory).not.toHaveBeenCalled();
    for (const current of [open(version('SENT')), open(version('DRAFT', 1), undefined, { currentVersion: 2 })]) {
      await expect(current.service.priceHistory(seller, QUOTE_ID, '1', CAP)).rejects.toMatchObject({ statusCode: 409, code: 'QUOTE_NOT_DRAFT' });
      expect(current.priceHistory).not.toHaveBeenCalled();
    }
  });

  it('khách lấy từ báo giá, bỏ chính báo giá đang lập', async () => {
    const { service, priceHistory } = open(version('DRAFT'), 'FULL');
    await service.priceHistory(seller, QUOTE_ID, '1', CAP.toUpperCase());
    expect(priceHistory).toHaveBeenCalledWith('t1', { quoteId: QUOTE_ID, customerId: 'c1', materialId: CAP, system: true });
  });

  it('BE-15: Đầy đủ trả đủ; Ẩn danh (mặc định) bỏ hẳn mã, khách, người phụ trách ở nhóm hệ thống; Tắt thì không tra', async () => {
    const full = await open(version('DRAFT'), 'FULL').service.priceHistory(seller, QUOTE_ID, '1', CAP);
    expect(full).toEqual({ systemVisibility: 'FULL', customer: [RECORD], system: [RECORD] });

    const hidden = await open(version('DRAFT')).service.priceHistory(seller, QUOTE_ID, '1', CAP);
    expect(hidden.systemVisibility).toBe('ANONYMOUS');
    expect(hidden.customer).toEqual([RECORD]);
    expect(Object.keys(hidden.system[0]).sort()).toEqual(['at', 'closed', 'orderDiscounted', 'quantity', 'source', 'unit', 'unitPrice']);
    expect(JSON.stringify(hidden.system)).not.toMatch(/BG-9|Khách Y/);

    const off = open(version('DRAFT'), 'OFF');
    await expect(off.service.priceHistory(seller, QUOTE_ID, '1', CAP)).resolves.toMatchObject({ systemVisibility: 'OFF', system: [] });
    expect(off.priceHistory).toHaveBeenCalledWith('t1', expect.objectContaining({ system: false }));
  });
});
