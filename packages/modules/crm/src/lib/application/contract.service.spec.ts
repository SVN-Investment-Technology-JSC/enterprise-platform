import { everythingScopes } from './data-scope.js';
import { CRM_NO_CAPABILITIES, type ContractDetail, type QuoteDetail } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './crm-actor.js';
import type { ContractLineRecord, ContractStore } from './contract-store.port.js';
import { ContractService } from './contract.service.js';
import type { CatalogReader } from './pricing-store.port.js';

const TENANT = 't1';
const CAP = '11111111-1111-4111-8111-111111111111';
const BT = '22222222-2222-4222-8222-222222222222';
const ID = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';
const QUOTE = '66666666-6666-4666-8666-666666666666';
const GONE = '99999999-9999-4999-8999-999999999999';

const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({
  ...CRM_NO_CAPABILITIES,
  tenantId: TENANT,
  userId: USER,
  displayName: 'Pháp chế',
  canReadAll: true,
  canWriteContract: true,
  ...extra,
});

function contract(extra: Partial<ContractDetail> = {}): ContractDetail {
  return {
    id: ID,
    code: 'HD2600001',
    type: 'SALE',
    title: 'Hợp đồng A',
    customerId: CUSTOMER,
    customerCode: 'KH1',
    customerName: 'Khách A',
    status: 'DRAFT',
    validFrom: '2026-01-01',
    validTo: null,
    value: 100_000_000,
    ownerUserId: USER,
    quoteId: null,
    quoteCode: null,
    updatedAt: '',
    signedDate: null,
    warrantyMonths: null,
    warehouseCode: 'KHO-1',
    note: null,
    revision: 3,
    lines: [
      { id: 'l1', lineNo: 1, materialId: CAP, materialCode: 'QA-KHO-CAP', materialName: 'Cáp', unit: 'Cái', materialKind: 'STOCK', quantity: 10, unitPrice: 1, vatRate: 10, discountPercent: 0, lineAmount: 10, note: null },
      { id: 'l2', lineNo: 2, materialId: BT, materialCode: 'QA-KHO-BT', materialName: 'Bảo trì', unit: 'Gói', materialKind: 'SERVICE', quantity: 1, unitPrice: 1, vatRate: 10, discountPercent: 0, lineAmount: 1, note: null },
    ],
    paymentTerms: [],
    reservation: null,
    orders: [],
    history: [],
    createdAt: '',
    ...extra,
  };
}

/** Kho giả: `gone` là id đã xoá khỏi danh mục; `down` là Kho không trả lời. */
function setup(detail = contract(), kho: { gone?: readonly string[]; down?: boolean } = {}) {
  const store = {
    listContracts: jest.fn(),
    getContract: jest.fn().mockResolvedValue(detail),
    createContract: jest.fn().mockResolvedValue(ID),
    createContractFromQuote: jest.fn().mockResolvedValue(ID),
    quoteContractPreview: jest.fn(),
    updateContract: jest.fn(),
    savePaymentTerms: jest.fn(),
    confirm: jest.fn().mockResolvedValue(undefined),
    transition: jest.fn().mockResolvedValue(undefined),
    reserveAttempt: jest.fn().mockResolvedValue(1),
    bumpReserveAttempt: jest.fn().mockResolvedValue(undefined),
    hasDeliveredOrders: jest.fn().mockResolvedValue(false),
    expireDue: jest.fn(),
  } satisfies jest.Mocked<ContractStore>;
  const catalog: CatalogReader = {
    materials: async (_tenant, ids) => {
      if (kho.down) throw new Error('Kho không trả lời');
      return new Map(
        [
          { id: CAP, code: 'QA-KHO-CAP', name: 'Cáp', unit: 'Cái', category: null, kind: 'STOCK' },
          { id: BT, code: 'QA-KHO-BT', name: 'Bảo trì', unit: 'Gói', category: null, kind: 'SERVICE' },
          { id: GONE, code: 'DV-TT-0010', name: 'Dịch vụ cũ', unit: 'Gói', category: null, kind: 'SERVICE' },
        ]
          .filter((material) => ids.includes(material.id) && !(kho.gone ?? []).includes(material.id))
          .map((material) => [material.id, material]),
      );
    },
    search: async () => [],
  };
  const dispatcher = { dispatch: jest.fn().mockResolvedValue(1) };
  // Báo giá trong phạm vi: chỉ QUOTE; id khác coi như ngoài phạm vi.
  const quotes = {
    getQuote: jest.fn(async (_tenant: string, _scope: unknown, id: string) =>
      id === QUOTE ? ({ id: QUOTE, customerId: CUSTOMER } as unknown as QuoteDetail) : undefined,
    ),
  };
  const service = new ContractService(
    store,
    { getCustomer: jest.fn().mockResolvedValue({ id: CUSTOMER }) },
    catalog,
    everythingScopes(),
    dispatcher,
    () => new Date('2026-10-27T03:00:00Z'),
    quotes,
  );
  return { store, dispatcher, service, quotes };
}

describe('ContractService', () => {
  it('xác nhận không giữ hàng ở Kho: không cần kho, không gọi Kho, ghi Hiệu lực không kèm phần giữ', async () => {
    const { store, service } = setup(contract({ warehouseCode: null }));
    await service.confirm(actor(), ID, { revision: 3 });
    expect(store.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-27');
    expect(store.reserveAttempt).not.toHaveBeenCalled();
  });

  it('ngày ký ghi lúc xác nhận: theo ngày người dùng chọn, không chọn thì giữ ngày đã nhập, chưa có thì hôm nay', async () => {
    const chosen = setup(contract({ warehouseCode: null }));
    await chosen.service.confirm(actor(), ID, { revision: 3, signedDate: '2026-10-20' });
    expect(chosen.store.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-20');
    const kept = setup(contract({ warehouseCode: null, signedDate: '2026-10-05' }));
    await kept.service.confirm(actor(), ID, { revision: 3 });
    expect(kept.store.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-05');
  });

  it('hợp đồng có kho cũ và dòng có số lượng: vẫn chỉ ghi Hiệu lực, không giữ hàng', async () => {
    const base = contract();
    const { store, service } = setup(contract({ lines: [{ ...base.lines[0], warehouseCode: 'KHO-2' }, base.lines[1]] }));
    await service.confirm(actor(), ID, { revision: 3 });
    expect(store.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-27');
  });

  it('đợt thanh toán lệch tổng hoặc đã quá ngày kết thúc thì không xác nhận', async () => {
    const terms = setup(
      contract({ paymentTerms: [{ id: 'p', seq: 1, name: 'Đợt 1', percent: 90, amount: 90_000_000, condition: 'SIGN', dueDate: null, dueDays: null, status: 'PENDING', note: null }] }),
    );
    await expect(terms.service.confirm(actor(), ID, { revision: 3 })).rejects.toMatchObject({ code: 'PAYMENT_TERMS_TOTAL' });
    const expired = setup(contract({ validTo: '2026-10-01' }));
    await expect(expired.service.confirm(actor(), ID, { revision: 3 })).rejects.toMatchObject({ code: 'CONTRACT_EXPIRED' });
    expect(terms.store.confirm).not.toHaveBeenCalled();
    expect(expired.store.confirm).not.toHaveBeenCalled();
  });

  it('hợp đồng nhập tay tối đa 1000 dòng', async () => {
    const { service } = setup();
    const create = (count: number) =>
      service.create(actor(), {
        type: 'SALE',
        customerId: CUSTOMER,
        title: 'Hợp đồng dài',
        validFrom: '2026-01-01',
        // Mỗi mặt hàng, đơn vị chỉ một dòng nên đổi đơn vị theo dòng.
        lines: Array.from({ length: count }, (_, index) => ({ materialId: CAP, unit: `ĐV ${index}`, unitPrice: 1 })),
      });
    await create(1000);
    await expect(create(1001)).rejects.toMatchObject({ code: 'TOO_MANY_LINES', message: 'Hợp đồng tối đa 1000 dòng.' });
  });

  it('không có quyền hợp đồng: 403; sai revision: 409', async () => {
    const { service } = setup();
    await expect(service.confirm(actor({ canWriteContract: false }), ID, { revision: 3 })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.confirm(actor(), ID, { revision: 2 })).rejects.toMatchObject({ code: 'STALE_VERSION' });
  });

  it('huỷ cần lý do, chặn khi đã có đơn giao hàng; huỷ xong gửi lệnh nhả', async () => {
    const active = setup(contract({ status: 'ACTIVE' }));
    await expect(active.service.cancel(actor(), ID, { revision: 3 })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    active.store.hasDeliveredOrders.mockResolvedValueOnce(true);
    await expect(active.service.cancel(actor(), ID, { revision: 3, reason: 'Khách huỷ' })).rejects.toMatchObject({ code: 'CONTRACT_HAS_DELIVERIES' });
    await active.service.cancel(actor(), ID, { revision: 3, reason: 'Khách huỷ' });
    expect(active.store.transition).toHaveBeenCalledWith(TENANT, ID, 3, { from: 'ACTIVE', to: 'CANCELLED', action: 'cancel', reason: 'Khách huỷ' }, USER);
    expect(active.dispatcher.dispatch).toHaveBeenCalledWith(TENANT);
  });

  it('TC-CON-01: tạo ba loại; số lượng không bắt buộc; giá trị mặc định cộng VAT của dòng có số lượng', async () => {
    const { store, service } = setup();
    for (const type of ['SALE', 'FRAMEWORK', 'PRINCIPLE'] as const) {
      await service.create(actor(), {
        type,
        customerId: CUSTOMER,
        title: `HĐ ${type}`,
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        lines: [{ materialId: CAP, quantity: type === 'SALE' ? 2 : null, unitPrice: 900_000 }],
      });
    }
    expect(store.createContract.mock.calls.map(([, record]) => [record.type, record.value])).toEqual([
      ['SALE', 1_980_000],
      ['FRAMEWORK', 0],
      ['PRINCIPLE', 0],
    ]);
    await service.create(actor(), { type: 'SALE', customerId: CUSTOMER, title: 'X', validFrom: '2026-01-01', lines: [{ materialId: CAP, unitPrice: 1 }] });
    const [, saleRecord, saleLines] = store.createContract.mock.calls[3];
    expect(saleRecord.value).toBe(0);
    expect(saleLines[0]).toMatchObject({ quantity: null, lineAmount: null });
    await expect(
      service.create(actor(), { type: 'SALE', customerId: CUSTOMER, title: 'X', validFrom: '2026-02-01', validTo: '2026-01-01' }),
    ).rejects.toMatchObject({ code: 'INVALID_VALIDITY' });
  });

  it('gắn báo giá khi lập: dòng lấy từ báo giá (bỏ qua lines gửi kèm), giá trị trống để store lấy tổng báo giá', async () => {
    const { store, service } = setup();
    await service.create(actor(), {
      type: 'SALE',
      customerId: CUSTOMER,
      title: 'HĐ theo báo giá',
      validFrom: '2026-01-01',
      quoteId: QUOTE.toUpperCase(),
      lines: [{ materialId: CAP, quantity: 99, unitPrice: 1 }],
    });
    expect(store.createContract).not.toHaveBeenCalled();
    expect(store.createContractFromQuote).toHaveBeenCalledWith(
      TENANT,
      QUOTE,
      expect.objectContaining({ type: 'SALE', customerId: CUSTOMER, title: 'HĐ theo báo giá', value: null, ownerUserId: USER }),
      USER,
    );
    await service.create(actor(), { type: 'SALE', customerId: CUSTOMER, title: 'HĐ', validFrom: '2026-01-01', quoteId: QUOTE, value: 5_000_000 });
    expect(store.createContractFromQuote.mock.calls[1][2].value).toBe(5_000_000);
  });

  it('gắn báo giá: chưa chọn khách thì lấy khách của báo giá; báo giá ngoài phạm vi 404; id sai 400', async () => {
    const { store, service, quotes } = setup();
    await service.create(actor(), { type: 'SALE', customerId: '', title: 'HĐ', validFrom: '2026-01-01', quoteId: QUOTE });
    expect(store.createContractFromQuote.mock.calls[0][2].customerId).toBe(CUSTOMER);
    expect(quotes.getQuote).toHaveBeenCalledWith(TENANT, { kind: 'all' }, QUOTE);
    await expect(
      service.create(actor(), { type: 'SALE', customerId: CUSTOMER, title: 'HĐ', validFrom: '2026-01-01', quoteId: ID }),
    ).rejects.toMatchObject({ statusCode: 404, message: 'Không tìm thấy báo giá.' });
    await expect(
      service.create(actor(), { type: 'SALE', customerId: CUSTOMER, title: 'HĐ', validFrom: '2026-01-01', quoteId: 'khong-phai-id' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REFERENCE' });
    expect(store.createContractFromQuote).toHaveBeenCalledTimes(1);
  });

  it('gắn báo giá cần quyền hợp đồng; sửa hợp đồng không gắn báo giá mới được; xem trước kiểm phạm vi báo giá', async () => {
    const { store, service } = setup();
    await expect(
      service.create(actor({ canWriteContract: false }), { type: 'SALE', customerId: CUSTOMER, title: 'HĐ', validFrom: '2026-01-01', quoteId: QUOTE }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.update(actor(), ID, { revision: 3, quoteId: QUOTE })).rejects.toMatchObject({ code: 'QUOTE_LINK_CREATE_ONLY' });
    expect(store.updateContract).not.toHaveBeenCalled();
    await expect(service.quotePreview(actor(), ID)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.quotePreview(actor({ canWriteContract: false }), QUOTE)).rejects.toMatchObject({ statusCode: 403 });
    store.quoteContractPreview.mockResolvedValue({ quoteId: QUOTE } as never);
    await expect(service.quotePreview(actor(), QUOTE)).resolves.toMatchObject({ quoteId: QUOTE });
    expect(store.quoteContractPreview).toHaveBeenCalledWith(TENANT, QUOTE);
  });

  it('dòng hợp đồng không có kho: kho gửi kèm bị bỏ qua; một mặt hàng, đơn vị chỉ một dòng', async () => {
    const { store, service } = setup();
    await service.create(actor(), {
      type: 'SALE',
      customerId: CUSTOMER,
      title: 'HĐ',
      validFrom: '2026-01-01',
      lines: [{ materialId: CAP, quantity: 2, unitPrice: 100, warehouseCode: 'kho-1' }],
    });
    expect(store.createContract.mock.calls[0][2][0]).toMatchObject({ quantity: 2, lineAmount: 200, warehouseCode: null });
    await expect(
      service.create(actor(), {
        type: 'FRAMEWORK',
        customerId: CUSTOMER,
        title: 'HĐ',
        validFrom: '2026-01-01',
        lines: [
          { materialId: CAP, unitPrice: 100, warehouseCode: 'KHO-1' },
          { materialId: CAP, unitPrice: 120, warehouseCode: 'KHO-2' },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_LINE', message: 'Dòng 2: mặt hàng và đơn vị đã có ở dòng khác.' });
  });

  it('hợp đồng lập từ báo giá: không thêm, sửa, bỏ dòng; sửa phần đầu vẫn được', async () => {
    const fromQuote = setup(contract({ quoteId: QUOTE, quoteCode: 'BG2600029' }));
    for (const lines of [[], [{ materialId: CAP, quantity: 10, unitPrice: 1 }], [{ materialId: CAP, quantity: 10, unitPrice: 1 }, { materialId: BT, quantity: 1, unitPrice: 1 }]]) {
      await expect(fromQuote.service.update(actor(), ID, { revision: 3, lines })).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONTRACT_LINES_FROM_QUOTE',
        message: 'Mặt hàng của hợp đồng lập từ báo giá được giữ theo báo giá đã chốt; muốn đổi thì sửa báo giá rồi lập lại hợp đồng.',
      });
    }
    expect(fromQuote.store.updateContract).not.toHaveBeenCalled();
    await fromQuote.service.update(actor(), ID, { revision: 3, title: 'Hợp đồng cáp đồng', signedDate: '2026-10-27' });
    const [, , , record, lines] = fromQuote.store.updateContract.mock.calls[0];
    expect(record).toMatchObject({ title: 'Hợp đồng cáp đồng', signedDate: '2026-10-27', value: 100_000_000 });
    expect(lines).toBeUndefined();
  });

  it('hợp đồng lập riêng (không báo giá): thay dòng được, giá trị tính lại từ dòng', async () => {
    const { store, service } = setup();
    await service.update(actor(), ID, { revision: 3, lines: [{ materialId: CAP, unitPrice: 50 }, { materialId: BT, quantity: 2, unitPrice: 100 }] });
    const [, , , record, lines] = store.updateContract.mock.calls[0];
    expect(lines?.map((line: ContractLineRecord) => [line.materialId, line.quantity, line.lineAmount])).toEqual([
      [CAP, null, null],
      [BT, 2, 200],
    ]);
    expect(record.value).toBe(220);
  });

  describe('chiết khấu của dòng (BE-19, 20, 21)', () => {
    const save = async (line: object, base = contract()) => {
      const { store, service } = setup(base);
      await service.update(actor(), ID, { revision: 3, lines: [{ materialId: CAP, quantity: 2, unitPrice: 90_000, ...line }] });
      const [, , , record, lines] = store.updateContract.mock.calls[0];
      return { record, line: (lines as ContractLineRecord[])[0] };
    };

    it('lưu chiết khấu để hiển thị; thành tiền và giá trị tính theo giá khung (sau chiết khấu)', async () => {
      const { record, line } = await save({ discountPercent: 10 });
      expect(line).toMatchObject({ unitPrice: 90_000, discountPercent: 10, lineAmount: 180_000 });
      expect(record.value).toBe(198_000);
    });

    it('client cũ không gửi chiết khấu: giữ giá trị đang có của dòng; gửi 0 thì xoá', async () => {
      const base = contract();
      const discounted = contract({ lines: [{ ...base.lines[0], discountPercent: 10 }] });
      expect((await save({}, discounted)).line.discountPercent).toBe(10);
      expect((await save({ discountPercent: 0 }, discounted)).line.discountPercent).toBe(0);
      expect((await save({})).line.discountPercent).toBe(0);
    });

    it.each([-1, 100, 'abc'])('chiết khấu %p bị từ chối', async (discountPercent) => {
      await expect(save({ discountPercent })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_LINE' });
    });
  });

  describe('vật tư không còn trong Kho', () => {
    const withGone = () => {
      const base = contract();
      return contract({
        lines: [
          base.lines[0],
          { ...base.lines[1], id: 'l2', lineNo: 2, materialId: GONE, materialCode: 'DV-TT-0010', materialName: 'Dịch vụ cũ' },
        ],
      });
    };

    it('đọc hợp đồng: chỉ dòng có vật tư đã xoá mang cờ materialMissing', async () => {
      const { service } = setup(withGone(), { gone: [GONE] });
      const detail = await service.get(actor(), ID);
      expect(detail.lines[0].materialMissing).toBeUndefined();
      expect(detail.lines[1]).toMatchObject({ materialMissing: true });
    });

    it('Kho không trả lời: không đánh dấu dòng nào', async () => {
      const { service } = setup(withGone(), { down: true });
      expect((await service.get(actor(), ID)).lines.some((entry) => entry.materialMissing)).toBe(false);
    });

    it('hợp đồng Nháp còn dòng hỏng: thay dòng hỏng bằng vật tư khác, hoặc bỏ dòng, không bị chặn bởi dòng hỏng còn lại', async () => {
      const { store, service } = setup(withGone(), { gone: [GONE] });
      await service.update(actor(), ID, { revision: 3, lines: [{ materialId: CAP, unitPrice: 50 }, { materialId: GONE, unitPrice: 100 }] });
      const [, , , , kept] = store.updateContract.mock.calls[0];
      expect(kept?.map((line: ContractLineRecord) => [line.materialId, line.materialCode])).toEqual([
        [CAP, 'QA-KHO-CAP'],
        [GONE, 'DV-TT-0010'],
      ]);
    });

    it('dòng mới với vật tư không có trong Kho vẫn bị từ chối', async () => {
      const { service } = setup(contract(), { gone: [GONE] });
      await expect(service.update(actor(), ID, { revision: 3, lines: [{ materialId: GONE, unitPrice: 1 }] })).rejects.toMatchObject({
        code: 'INVALID_LINE',
        message: expect.stringContaining('không có trong danh mục Kho'),
      });
    });
  });
});
