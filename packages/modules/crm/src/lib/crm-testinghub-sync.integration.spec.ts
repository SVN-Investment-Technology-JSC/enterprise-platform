import { randomUUID } from 'node:crypto';
import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './application/crm-actor.js';
import { CustomerService } from './application/customer.service.js';
import { CrmDataScopeService } from './application/data-scope.js';
import type { CatalogMaterial, CatalogReader } from './application/pricing-store.port.js';
import type { ProcedureClient } from './application/quote-store.port.js';
import { QuoteService } from './application/quote.service.js';
import type { ReportingLineSnapshot } from './domain/reporting-line.js';
import type { TestinghubVolumePayload } from './domain/testinghub-volume.js';
import type { TestinghubVolumeDetail } from './domain/testinghub-inbound.js';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { seedPriceList } from './crm-test-price-lists.js';
import {
  TestinghubRejectedError,
  TestinghubUnavailableError,
  type TestinghubChange,
  type TestinghubChangesPage,
  type TestinghubClient,
  type TestinghubImported,
} from './infrastructure/http-testinghub-client.js';
import { PostgresCustomerStore } from './infrastructure/postgres-customer.store.js';
import { PostgresOpportunityStore } from './infrastructure/postgres-opportunity.store.js';
import { PostgresPricingStore } from './infrastructure/postgres-pricing.store.js';
import { PostgresQuoteSettingsStore } from './infrastructure/postgres-quote-settings.store.js';
import { PostgresQuoteStore } from './infrastructure/postgres-quote.store.js';
import { PostgresApprovalLinks } from './infrastructure/quote-procedure-links.js';
import { CrmError } from './domain/crm.error.js';
import { TestinghubSync } from './infrastructure/testinghub-sync.js';
import { TestinghubInbound } from './infrastructure/testinghub-inbound.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;
// Mỗi ca đi trọn luồng lập, duyệt, gửi khách, chấp nhận rồi mới đồng bộ.
jest.setTimeout(60_000);

const MBA = randomUUID();
const MC = randomUUID();
const TRAVEL = randomUUID();
const NV1 = randomUUID();
const ORGANIZATION: ReportingLineSnapshot = { positions: [{ id: 'p-nv1', reportsToPositionId: null }], assignments: [{ userId: NV1, positionId: 'p-nv1' }] };

/** Dịch vụ thí nghiệm `MBA-01`, `MC-01` và phí công tác (không gắn thiết bị). */
class FakeCatalog implements CatalogReader {
  readonly known: CatalogMaterial[] = [
    { id: MBA, code: 'MBA-01', name: 'Đo điện trở cách điện MBA', unit: 'Lần', category: null, kind: 'SERVICE', avgCost: null, totalAvailable: null },
    { id: MC, code: 'MC-01', name: 'Đo thời gian máy cắt', unit: 'Lần', category: null, kind: 'SERVICE', avgCost: null, totalAvailable: null },
    { id: TRAVEL, code: 'CONG-TAC', name: 'Phí công tác', unit: 'Chuyến', category: null, kind: 'SERVICE', avgCost: null, totalAvailable: null },
  ];
  async materials(_tenantId: string, ids: readonly string[]) {
    return new Map(this.known.filter((material) => ids.includes(material.id)).map((material) => [material.id, material]));
  }
  async search() {
    return this.known;
  }
}

const noProcedure: ProcedureClient = {
  startInstance: async () => {
    throw new Error('không dùng');
  },
  publishedDefinition: async () => {
    throw new Error('không dùng');
  },
  listPublished: async () => [],
};

/** Testinghub giả: nhập phiếu chống lặp theo `external_ref`, từ chối mã giá lạ, danh sách thay đổi đặt trước. */
class FakeTestinghub implements TestinghubClient {
  readonly imports: TestinghubVolumePayload[] = [];
  readonly byRef = new Map<string, string>();
  readonly priceCodes = new Set(['MBA-01', 'MC-01']);
  available = true;
  changePages: TestinghubChangesPage[] = [];
  readonly cursorsAsked: (string | null)[] = [];
  readonly details = new Map<string, TestinghubVolumeDetail>();

  async volumeList(id: string): Promise<TestinghubVolumeDetail | null> {
    if (!this.available) throw new TestinghubUnavailableError('Không kết nối được Testinghub: ECONNREFUSED');
    return this.details.get(id) ?? null;
  }

  async importVolumeList(payload: TestinghubVolumePayload): Promise<TestinghubImported> {
    if (!this.available) throw new TestinghubUnavailableError('Không kết nối được Testinghub: ECONNREFUSED');
    this.imports.push(payload);
    const unknown = payload.devices.flatMap((device) => device.indicators.map((i) => i.price_code)).filter((code) => !this.priceCodes.has(code));
    if (unknown.length) throw new TestinghubRejectedError(400, `ERR_VOLUME::INVALID_PRICE_CODE [${unknown.join(', ')}]`);
    const existing = this.byRef.get(payload.external_ref);
    if (existing) return { created: false, volumeListId: existing, volumeStatus: 'draft' };
    const id = String(100 + this.byRef.size);
    this.byRef.set(payload.external_ref, id);
    return { created: true, volumeListId: id, volumeStatus: 'draft' };
  }

  async changes(after: string | null): Promise<TestinghubChangesPage> {
    if (!this.available) throw new TestinghubUnavailableError('Không kết nối được Testinghub: ECONNREFUSED');
    this.cursorsAsked.push(after);
    return this.changePages.shift() ?? { items: [], cursor: after ?? '0:0', hasMore: false };
  }
}

const change = (overrides: Partial<TestinghubChange>): TestinghubChange => ({
  volumeListId: '100',
  rootVolumeListId: null,
  versionNo: 1,
  volumeStatus: 'draft',
  volumeCode: null,
  externalRef: null,
  deleted: false,
  createdAt: new Date().toISOString(),
  ...overrides,
});

integration('Kinh doanh: đồng bộ báo giá với Testinghub (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  const tenantId = randomUUID();
  const nv1: CrmActor = {
    ...CRM_NO_CAPABILITIES,
    tenantId,
    userId: NV1,
    displayName: 'Nhân viên kinh doanh',
    canWriteOpportunity: true,
    canWriteQuote: true,
    canViewQuoteCost: true,
  };
  const testinghub = new FakeTestinghub();
  let quotes: QuoteService;
  let sync: TestinghubSync;
  let customerId: string;
  let priceListId: string;

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    const scopes = new CrmDataScopeService({ snapshot: async () => ORGANIZATION });
    const customerStore = new PostgresCustomerStore(handle.database);
    const settingsStore = new PostgresQuoteSettingsStore(handle.database);
    quotes = new QuoteService(
      new PostgresQuoteStore(handle.database),
      settingsStore,
      new PostgresPricingStore(handle.database),
      new FakeCatalog(),
      customerStore,
      new PostgresOpportunityStore(handle.database),
      scopes,
      new PostgresApprovalLinks(handle.database, noProcedure),
      { snapshot: async () => ORGANIZATION },
    );
    priceListId = await seedPriceList(handle.pool, {
      code: 'BG-TN',
      name: 'Bảng giá thí nghiệm',
      items: [
        { materialId: MBA, materialCode: 'MBA-01', materialName: 'Đo điện trở cách điện MBA', unit: 'Lần', price: 1_000_000, vatRate: 0 },
        { materialId: MC, materialCode: 'MC-01', materialName: 'Đo thời gian máy cắt', unit: 'Lần', price: 2_000_000, vatRate: 0 },
        { materialId: TRAVEL, materialCode: 'CONG-TAC', materialName: 'Phí công tác', unit: 'Chuyến', price: 500_000, vatRate: 0 },
      ],
    });
    customerId = (await new CustomerService(customerStore, scopes).create(nv1, { name: 'Công ty Điện lực A', ownerUserId: NV1 })).id;
    sync = new TestinghubSync(handle.database, testinghub, { baseUrl: 'http://testinghub.test/api/v1', token: 'thk_x', tenantId }, {
      people: async () => [{ userId: NV1, displayName: 'Nguyễn Văn A' }],
    });
    // Lượt đầu ghi mốc bật đồng bộ: báo giá chấp nhận trước mốc này không gửi.
    expect(await sync.run(tenantId)).toEqual({ sent: 0, rejected: 0, statusChanges: 0, received: 0, receiveFailed: 0, error: null });
  }, 120_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  /** Báo giá có 2 dòng MBA T1, 1 dòng máy cắt và 1 dòng phí công tác; khách đã chấp nhận. */
  async function acceptedQuote(extraLine?: { materialId: string }) {
    const created = await quotes.create(nv1, { customerId, priceListId, quoteName: 'Thí nghiệm định kỳ 2027' });
    const device = { plantName: 'NMĐ Tân An', voltageKv: 110, deviceName: 'MBA T1' };
    let current = await quotes.addLines(nv1, created.id, 1, {
      revision: created.version.revision,
      lines: [
        { materialId: MBA, quantity: 2, ...device },
        { materialId: MC, quantity: 1, plantName: 'NMĐ Tân An', voltageKv: 110, deviceName: 'MC 171' },
        { materialId: TRAVEL, quantity: 1 },
        ...(extraLine ? [{ ...extraLine, quantity: 1, ...device }] : []),
      ],
    });
    current = await quotes.submit(nv1, current.id, 1, { revision: current.version.revision });
    current = await quotes.send(nv1, current.id, 1, { revision: current.version.revision });
    return quotes.accept(nv1, current.id, 1, { revision: current.version.revision });
  }

  const quoteRow = async (id: string) =>
    (
      await handle.pool.query(
        `SELECT external_system, external_id, external_origin, external_status, external_error, external_error_at FROM crm_schema.quotes WHERE id = $1`,
        [id],
      )
    ).rows[0];

  it('ba ô thiết bị lưu theo dòng, sửa được, xoá được bằng chuỗi rỗng; dòng không gắn thiết bị để trống', async () => {
    const created = await quotes.create(nv1, { customerId, priceListId });
    let detail = await quotes.addLine(nv1, created.id, 1, {
      revision: created.version.revision,
      materialId: MBA,
      quantity: 1,
      plantName: '  NMĐ Tân An ',
      voltageKv: 22.5,
      deviceName: 'MBA T2',
    });
    expect(detail.version.lines[0]).toMatchObject({ plantName: 'NMĐ Tân An', voltageKv: 22.5, deviceName: 'MBA T2' });
    detail = await quotes.updateLine(nv1, detail.id, 1, detail.version.lines[0].id, { revision: detail.version.revision, quantity: 3 });
    expect(detail.version.lines[0]).toMatchObject({ quantity: 3, plantName: 'NMĐ Tân An', voltageKv: 22.5, deviceName: 'MBA T2' });
    detail = await quotes.updateLine(nv1, detail.id, 1, detail.version.lines[0].id, {
      revision: detail.version.revision,
      quantity: 3,
      deviceName: 'MBA T3',
      voltageKv: null,
    });
    expect(detail.version.lines[0]).toMatchObject({ plantName: 'NMĐ Tân An', voltageKv: null, deviceName: 'MBA T3' });
    detail = await quotes.updateLine(nv1, detail.id, 1, detail.version.lines[0].id, { revision: detail.version.revision, quantity: 3, plantName: '' });
    expect(detail.version.lines[0]).toMatchObject({ plantName: null, deviceName: 'MBA T3' });
    await expect(
      quotes.updateLine(nv1, detail.id, 1, detail.version.lines[0].id, { revision: detail.version.revision, quantity: 3, voltageKv: -1 }),
    ).rejects.toMatchObject({ code: 'INVALID_NUMBER' });
    detail = await quotes.addLine(nv1, detail.id, 1, { revision: detail.version.revision, materialId: TRAVEL, quantity: 1 });
    expect(detail.version.lines[1]).toMatchObject({ plantName: null, voltageKv: null, deviceName: null });
  });

  it('báo giá khách chấp nhận: gửi một phiếu gồm các dòng gắn thiết bị, ghi id phiếu và lịch sử; lượt sau không gửi lại', async () => {
    const accepted = await acceptedQuote();
    expect(accepted.status).toBe('ACCEPTED');
    const first = await sync.run(tenantId);
    expect(first).toEqual({ sent: 1, rejected: 0, statusChanges: 0, received: 0, receiveFailed: 0, error: null });
    const payload = testinghub.imports.at(-1);
    expect(payload).toMatchObject({
      external_ref: accepted.code,
      customer_name: 'Công ty Điện lực A',
      scope_name: 'Thí nghiệm định kỳ 2027',
      in_charge_name: 'Nguyễn Văn A',
      discount_percent: 0,
    });
    expect(payload?.devices).toEqual([
      expect.objectContaining({
        plant_name: 'NMĐ Tân An',
        voltage_kv: 110,
        device_name: 'MBA T1',
        indicators: [{ price_code: 'MBA-01', quantity: 2, unit_price: 1_000_000, price_note: null }],
      }),
      expect.objectContaining({ device_name: 'MC 171', indicators: [expect.objectContaining({ price_code: 'MC-01', unit_price: 2_000_000 })] }),
    ]);
    expect(await quoteRow(accepted.id)).toMatchObject({ external_system: 'testinghub', external_id: '100', external_origin: 'ERP', external_status: 'draft', external_error: null });
    const detail = await quotes.get(nv1, accepted.id);
    expect(detail.external).toMatchObject({ system: 'testinghub', externalId: '100', origin: 'ERP', externalStatus: 'draft', error: null });
    expect(detail.history.some((entry) => entry.action === 'testinghub-sent')).toBe(true);
    const version = await handle.pool.query(`SELECT external_id FROM crm_schema.quote_versions WHERE quote_id = $1 AND version_no = 1`, [accepted.id]);
    expect(version.rows[0].external_id).toBe('100');

    const count = testinghub.imports.length;
    expect(await sync.run(tenantId)).toEqual({ sent: 0, rejected: 0, statusChanges: 0, received: 0, receiveFailed: 0, error: null });
    expect(testinghub.imports).toHaveLength(count);
  });

  it('Testinghub từ chối mã giá: ghi lý do lên báo giá, không gửi lại trong một giờ, quá giờ thì gửi lại', async () => {
    testinghub.priceCodes.delete('MC-01');
    const accepted = await acceptedQuote();
    expect(await sync.run(tenantId)).toMatchObject({ sent: 0, rejected: 1, error: null });
    expect(await quoteRow(accepted.id)).toMatchObject({
      external_id: null,
      external_error: 'Mã dịch vụ chưa có trong bảng mã giá Testinghub: MC-01',
    });
    expect((await quotes.get(nv1, accepted.id)).external).toMatchObject({ externalId: null, error: expect.stringContaining('MC-01') });
    const count = testinghub.imports.length;
    await sync.run(tenantId);
    expect(testinghub.imports).toHaveLength(count);

    testinghub.priceCodes.add('MC-01');
    await handle.pool.query(`UPDATE crm_schema.quotes SET external_error_at = now() - interval '2 hours' WHERE id = $1`, [accepted.id]);
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1, rejected: 0 });
    expect(await quoteRow(accepted.id)).toMatchObject({ external_id: expect.any(String), external_error: null, external_error_at: null });
  });

  it('không gọi được Testinghub: dừng lượt, ghi lỗi trạng thái job, báo giá không bị đánh lỗi; lượt sau gửi được', async () => {
    const accepted = await acceptedQuote();
    testinghub.available = false;
    const failed = await sync.run(tenantId);
    expect(failed?.error).toContain('ECONNREFUSED');
    expect(await quoteRow(accepted.id)).toMatchObject({ external_id: null, external_error: null });
    const state = await handle.pool.query(`SELECT last_error, last_run_at FROM crm_schema.external_sync_state WHERE system = 'testinghub'`);
    expect(state.rows[0].last_error).toContain('ECONNREFUSED');
    testinghub.available = true;
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1, error: null });
    const recovered = await handle.pool.query(`SELECT last_error FROM crm_schema.external_sync_state WHERE system = 'testinghub'`);
    expect(recovered.rows[0].last_error).toBeNull();
  });

  it('báo giá chấp nhận trước lúc bật đồng bộ thì không gửi', async () => {
    await handle.pool.query(`UPDATE crm_schema.external_sync_state SET enabled_at = now() + interval '1 day' WHERE system = 'testinghub'`);
    const accepted = await acceptedQuote();
    expect(await sync.run(tenantId)).toMatchObject({ sent: 0 });
    expect(await quoteRow(accepted.id)).toMatchObject({ external_id: null, external_error: null });
    await handle.pool.query(`UPDATE crm_schema.external_sync_state SET enabled_at = now() - interval '1 day' WHERE system = 'testinghub'`);
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1 });
  });

  it('BE-07: hoàn tác chấp nhận trước lượt gửi thì không gửi; chấp nhận lại thì gửi; đã gửi thì không hoàn tác được', async () => {
    const accepted = await acceptedQuote();
    const reopened = await quotes.reopen(nv1, accepted.id, 1, { revision: accepted.version.revision, reason: 'Bấm nhầm' });
    expect(await sync.run(tenantId)).toMatchObject({ sent: 0 });
    await quotes.accept(nv1, accepted.id, 1, { revision: reopened.version.revision });
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1 });
    const sent = await quotes.get(nv1, accepted.id);
    await expect(quotes.reopen(nv1, accepted.id, 1, { revision: sent.version.revision, reason: 'Bấm nhầm' })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('phiếu gửi từ ERP đổi trạng thái bên Testinghub: ghi lên báo giá và lịch sử một lần; con trỏ được lưu', async () => {
    const accepted = await acceptedQuote();
    await sync.run(tenantId);
    const linked = await quoteRow(accepted.id);
    testinghub.changePages = [
      {
        items: [
          change({ volumeListId: linked.external_id, externalRef: accepted.code, volumeStatus: 'confirmed' }),
          // Phiếu lập bên Testinghub: chưa đồng bộ về.
          change({ volumeListId: '999', externalRef: null, volumeStatus: 'draft' }),
        ],
        cursor: '55:0',
        hasMore: false,
      },
    ];
    expect(await sync.run(tenantId)).toMatchObject({ statusChanges: 1 });
    expect(await quoteRow(accepted.id)).toMatchObject({ external_status: 'confirmed' });
    const history = (await quotes.get(nv1, accepted.id)).history.filter((entry) => entry.action === 'testinghub-status');
    expect(history).toEqual([expect.objectContaining({ reason: `Phiếu #${linked.external_id}: Đã chốt` })]);
    const state = await handle.pool.query(`SELECT changes_cursor FROM crm_schema.external_sync_state WHERE system = 'testinghub'`);
    expect(state.rows[0].changes_cursor).toBe('55:0');

    testinghub.changePages = [
      { items: [change({ volumeListId: linked.external_id, externalRef: accepted.code, volumeStatus: 'confirmed' })], cursor: '56:0', hasMore: false },
    ];
    expect(await sync.run(tenantId)).toMatchObject({ statusChanges: 0 });
    expect(testinghub.cursorsAsked.at(-1)).toBe('55:0');
  });

  it('tenant khác tenant đã cấu hình thì không chạy', async () => {
    expect(await sync.run(randomUUID())).toBeNull();
  });

  describe('chiều Testinghub → ERP: phiếu lập bên Testinghub thành báo giá', () => {
    const hub = new FakeTestinghub();
    const catalog = new FakeCatalog();
    let inboundSync: TestinghubSync;
    let defaultOwner: string | null = null;
    let nextId = 500;
    /** Số lần ghi nội dung sẽ lỗi (worker chết giữa chừng sau khi đã tạo báo giá). */
    let failWrites = 0;
    /** Kho giả: `rejectServices` là lý do Kho từ chối, `assetCodes` là mã đang dùng cho thiết bị. */
    let rejectServices: string | null = null;
    const assetCodes = new Set<string>();
    const servicesAsked: string[][] = [];
    class FlakyQuoteStore extends PostgresQuoteStore {
      override saveVersion(...args: Parameters<PostgresQuoteStore['saveVersion']>): Promise<number> {
        if (failWrites > 0) {
          failWrites -= 1;
          return Promise.reject(new Error('mất kết nối DB'));
        }
        return super.saveVersion(...args);
      }
    }
    const retryNow = (id: string) => handle.pool.query(`UPDATE crm_schema.external_inbound SET next_attempt_at = now() WHERE external_id = $1`, [id]);
    const linkedQuotes = async (scope: string) =>
      Number((await handle.pool.query(`SELECT count(DISTINCT quote_id) AS n FROM crm_schema.quote_versions WHERE quote_name = $1`, [scope])).rows[0].n);

    const detail = (id: string, overrides: Partial<TestinghubVolumeDetail> = {}): TestinghubVolumeDetail => ({
      id,
      rootId: null,
      versionNo: 1,
      status: 'draft',
      code: `KL-${id}`,
      externalRef: null,
      customerName: 'CÔNG TY  điện lực a',
      customerAddress: null,
      scopeName: 'Thí nghiệm TBA 110 kV Hoà Khánh',
      receivedDate: '2026-12-20',
      note: null,
      discountPercent: 0,
      createdByEmail: 'nv1@savina.vn',
      createdByName: 'Nhân viên 1',
      devices: [
        {
          plantName: 'TBA Hoà Khánh',
          voltageKv: 110,
          deviceName: 'MBA T1',
          indicators: [
            { priceCode: 'MBA-01', categoryName: 'Đo cách điện', quantity: 2, unitPrice: 900_000 },
            { priceCode: 'mc-01', categoryName: 'Đo thời gian', quantity: 1, unitPrice: 1_500_000 },
          ],
        },
      ],
      ...overrides,
    });
    /** Đặt phiếu vào Testinghub giả và vào danh sách thay đổi của lượt sau. */
    const publish = (...details: TestinghubVolumeDetail[]) => {
      for (const item of details) hub.details.set(item.id, item);
      hub.changePages.push({
        items: details.map((item) => change({ volumeListId: item.id, rootVolumeListId: item.rootId, versionNo: item.versionNo, volumeStatus: item.status })),
        cursor: `${(nextId += 1)}:0`,
        hasMore: false,
      });
    };
    const inboundRow = async (id: string) =>
      (await handle.pool.query(`SELECT status, quote_id, error FROM crm_schema.external_inbound WHERE system = 'testinghub' AND external_id = $1`, [id])).rows[0];
    const quoteOf = async (id: string) => {
      const row = await inboundRow(id);
      return quotes.get(nv1, row.quote_id);
    };

    beforeAll(async () => {
      inboundSync = new TestinghubSync(
        handle.database,
        hub,
        { baseUrl: 'http://testinghub.test/api/v1', token: 'thk_x', tenantId },
        { people: async () => [] },
        new TestinghubInbound({
          database: handle.database,
          client: hub,
          quotes: new FlakyQuoteStore(handle.database),
          customers: new PostgresCustomerStore(handle.database),
          materialsByCode: async (_tenant, codes) =>
            new Map(catalog.known.filter((material) => codes.includes(material.code.toUpperCase())).map((material) => [material.code.toUpperCase(), material])),
          createServices: async (_tenant, services) => {
            servicesAsked.push(services.map((service) => service.code));
            if (rejectServices) throw new CrmError('INVENTORY_REJECTED', rejectServices, 400);
            for (const service of services) {
              if (assetCodes.has(service.code)) continue;
              catalog.known.push({ id: randomUUID(), code: service.code, name: service.name, unit: service.unit, category: null, kind: 'SERVICE', avgCost: null, totalAvailable: null });
            }
          },
          userIdsByEmail: async () => new Map([['nv1@savina.vn', NV1]]),
          get defaultOwnerId() {
            return defaultOwner;
          },
        }),
      );
      // Lượt đầu ghi mốc bật chiều này.
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 0, receiveFailed: 0, error: null });
    });

    it('phiếu mới: báo giá Nháp, khách khớp theo tên bỏ dấu, người phụ trách khớp email, dòng giá của phiếu, VAT 0, thiết bị', async () => {
      publish(detail('501', { discountPercent: 10 }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1, receiveFailed: 0, error: null });
      expect(await inboundRow('501')).toMatchObject({ status: 'DONE', error: null });
      const quote = await quoteOf('501');
      expect(quote).toMatchObject({ customerId, ownerUserId: NV1, status: 'DRAFT', quoteName: 'Thí nghiệm TBA 110 kV Hoà Khánh' });
      expect(quote.external).toMatchObject({ origin: 'EXTERNAL', externalId: '501', externalStatus: 'draft' });
      expect(quote.version.lines).toEqual([
        expect.objectContaining({ materialCode: 'MBA-01', quantity: 2, unitPrice: 900_000, vatRate: 0, lineAmount: 1_800_000, plantName: 'TBA Hoà Khánh', voltageKv: 110, deviceName: 'MBA T1' }),
        expect.objectContaining({ materialCode: 'MC-01', quantity: 1, unitPrice: 1_500_000, vatRate: 0, lineAmount: 1_500_000 }),
      ]);
      expect(quote.version.totals).toMatchObject({ grossAmount: 3_300_000, netAmount: 2_970_000, vatAmount: 0, totalAmount: 2_970_000 });
      expect(quote.version.form).toMatchObject({ discountMode: 'ORDER' });
      expect(quote.history.some((entry) => entry.action === 'testinghub-created')).toBe(true);
    });

    it('báo giá từ Testinghub bị chặn sửa, gửi duyệt, xoá ở ERP (409)', async () => {
      const quote = await quoteOf('501');
      const managed = { code: 'QUOTE_MANAGED_BY_TESTINGHUB' };
      await expect(quotes.addLine(nv1, quote.id, 1, { revision: quote.version.revision, materialId: MBA, quantity: 1 })).rejects.toMatchObject(managed);
      await expect(quotes.submit(nv1, quote.id, 1, { revision: quote.version.revision })).rejects.toMatchObject(managed);
      await expect(quotes.remove({ ...nv1, canDeleteQuote: true }, quote.id)).rejects.toMatchObject(managed);
    });

    it('phiếu sửa khi còn nháp: ghi lại tại chỗ; nội dung như cũ thì không ghi', async () => {
      const before = await quoteOf('501');
      publish(detail('501', { discountPercent: 10, devices: [{ ...detail('501').devices[0], indicators: [{ priceCode: 'MBA-01', categoryName: 'Đo cách điện', quantity: 3, unitPrice: 900_000 }] }] }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1 });
      const after = await quoteOf('501');
      expect(after.id).toBe(before.id);
      expect(after.versions).toHaveLength(1);
      expect(after.version.lines).toEqual([expect.objectContaining({ materialCode: 'MBA-01', quantity: 3, lineAmount: 2_700_000 })]);
      publish(hub.details.get('501') as TestinghubVolumeDetail);
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 0, receiveFailed: 0 });
      expect((await quoteOf('501')).version.revision).toBe(after.version.revision);
    });

    it('chốt phiếu: báo giá thành Khách chấp nhận; bản điều chỉnh sau chốt là báo giá mới liên kết báo giá cũ', async () => {
      publish({ ...(hub.details.get('501') as TestinghubVolumeDetail), status: 'confirmed' });
      await inboundSync.run(tenantId);
      const accepted = await quoteOf('501');
      expect(accepted).toMatchObject({ status: 'ACCEPTED', acceptedVersion: 1 });
      expect(accepted.external).toMatchObject({ externalStatus: 'confirmed' });

      publish(detail('502', { rootId: '501', versionNo: 2 }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1 });
      const revised = await quoteOf('502');
      expect(revised.id).not.toBe(accepted.id);
      expect(revised).toMatchObject({ status: 'DRAFT', customerId });
      const links = await handle.pool.query(
        `SELECT quote_id, target_id FROM crm_schema.quote_links WHERE target_type = 'QUOTE' AND quote_id = ANY($1::uuid[])`,
        [[accepted.id, revised.id]],
      );
      expect(links.rows).toEqual(
        expect.arrayContaining([
          { quote_id: revised.id, target_id: accepted.id },
          { quote_id: accepted.id, target_id: revised.id },
        ]),
      );
    });

    it('bản điều chỉnh khi bản trước chưa chốt: phiên bản mới của cùng báo giá', async () => {
      publish(detail('503'));
      await inboundSync.run(tenantId);
      const first = await quoteOf('503');
      publish(detail('504', { rootId: '503', versionNo: 2, scopeName: 'Phạm vi sửa' }));
      await inboundSync.run(tenantId);
      const second = await quoteOf('504');
      expect(second.id).toBe(first.id);
      expect(second.currentVersion).toBe(2);
      expect(second.versions.map((version) => version.status)).toEqual(['DRAFT', 'SUPERSEDED']);
    });

    const withCode = (priceCode: string): Partial<TestinghubVolumeDetail> => ({
      devices: [{ plantName: 'NM', voltageKv: null, deviceName: 'MC', deviceType: 'Máy cắt', indicators: [{ priceCode, categoryName: 'Đo mới', quantity: 1, unitPrice: 100_000 }] }],
    });

    it('mã giá chưa có ở Kho: tạo dịch vụ cùng mã rồi thành báo giá ngay trong lượt đó; lượt sau không tạo lại', async () => {
      publish(detail('505', withCode('moi-01')));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1, receiveFailed: 0 });
      expect(await inboundRow('505')).toMatchObject({ status: 'DONE', error: null });
      expect((await quoteOf('505')).version.lines).toEqual([
        expect.objectContaining({ materialCode: 'MOI-01', materialName: 'Đo mới - Máy cắt', unit: 'Cái', unitPrice: 100_000 }),
      ]);
      expect(servicesAsked).toEqual([['MOI-01']]);

      publish(detail('515', withCode('MOI-01')));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1 });
      expect(servicesAsked).toHaveLength(1);
    });

    it('Kho không tạo được dịch vụ hoặc mã đang dùng cho thiết bị: báo lý do, không tạo báo giá; hết vướng thì ghi được', async () => {
      rejectServices = 'Tên tối đa 255 ký tự.';
      publish(detail('516', withCode('MOI-02')));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 0, receiveFailed: 1 });
      const rejected = 'Kho ERP không tạo được dịch vụ MOI-02: Tên tối đa 255 ký tự.';
      expect(await inboundRow('516')).toMatchObject({ status: 'ERROR', quote_id: null, error: rejected });
      expect(await quotes.testinghubInbound(nv1)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ externalId: '516', status: 'ERROR', title: 'KL-516 · CÔNG TY  điện lực a · Thí nghiệm TBA 110 kV Hoà Khánh', error: rejected }),
        ]),
      );

      rejectServices = null;
      assetCodes.add('MOI-02');
      await retryNow('516');
      expect(await inboundSync.run(tenantId)).toMatchObject({ receiveFailed: 1 });
      expect(await inboundRow('516')).toMatchObject({ error: 'Mã đang dùng cho thiết bị, tài sản trong Kho ERP: MOI-02.' });

      assetCodes.clear();
      await retryNow('516');
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1 });
    });

    it('chưa có người phụ trách: dừng trước, không tạo dịch vụ ở Kho', async () => {
      const asked = servicesAsked.length;
      publish(detail('517', { ...withCode('MOI-03'), createdByEmail: 'la@ngoai.vn', createdByName: 'Người Lạ' }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 0, receiveFailed: 1 });
      expect((await inboundRow('517')).error).toContain('Không tìm được người phụ trách');
      expect(servicesAsked).toHaveLength(asked);
    });

    it('khách chưa có: tạo khách mới; người lập không khớp email: dùng người mặc định, không có thì báo lỗi', async () => {
      publish(detail('506', { customerName: 'Công ty Mới Toanh', createdByEmail: 'la@ngoai.vn' }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ receiveFailed: 1 });
      expect((await inboundRow('506')).error).toContain('Không tìm được người phụ trách');
      defaultOwner = NV1;
      await handle.pool.query(`UPDATE crm_schema.external_inbound SET next_attempt_at = now() WHERE external_id = '506'`);
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1 });
      const quote = await quoteOf('506');
      expect(quote.customerId).not.toBe(customerId);
      expect(quote).toMatchObject({ customerName: 'Công ty Mới Toanh', ownerUserId: NV1 });
      defaultOwner = null;
    });

    it('chỉ tiêu chưa có đơn giá: chờ, không tạo báo giá', async () => {
      publish(detail('507', { devices: [{ plantName: 'NM', voltageKv: null, deviceName: 'MC', indicators: [{ priceCode: 'MC-01', categoryName: 'Đo thời gian', quantity: 1, unitPrice: null }] }] }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ receiveFailed: 1 });
      expect(await inboundRow('507')).toMatchObject({ status: 'ERROR', quote_id: null, error: expect.stringContaining('chưa có đơn giá') });
    });

    it('lỗi giữa chừng sau khi tạo báo giá: lượt sau ghi tiếp vào đúng báo giá đó, không tạo trùng', async () => {
      failWrites = 1;
      publish(detail('520', { scopeName: 'Lỗi giữa chừng' }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ receiveFailed: 1 });
      expect((await inboundRow('520')).error).toContain('mất kết nối DB');
      await retryNow('520');
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1, receiveFailed: 0 });
      expect((await quoteOf('520')).version.lines).toHaveLength(2);
      expect(await handle.pool.query(`SELECT 1 FROM crm_schema.quote_versions WHERE external_id = '520'`)).toMatchObject({ rowCount: 1 });
      expect(await linkedQuotes('Lỗi giữa chừng')).toBe(1);
    });

    it('phiếu huỷ, rồi mở lại và sửa trong cùng một lượt quét: báo giá có nội dung mới; đổi khách thì báo giá đổi khách', async () => {
      publish(detail('521', { status: 'cancelled' }));
      await inboundSync.run(tenantId);
      expect((await quoteOf('521')).status).toBe('DECLINED');
      const line = { priceCode: 'MBA-01', categoryName: 'Đo cách điện', quantity: 7, unitPrice: 900_000 };
      publish(detail('521', { customerName: 'Khách Đổi Lại', devices: [{ plantName: 'NM', voltageKv: 22, deviceName: 'MBA T2', indicators: [line] }] }));
      await inboundSync.run(tenantId);
      const reopened = await quoteOf('521');
      expect(reopened).toMatchObject({ status: 'DRAFT', customerName: 'Khách Đổi Lại' });
      expect(reopened.version.lines).toEqual([expect.objectContaining({ quantity: 7, deviceName: 'MBA T2' })]);
    });

    it('báo giá đã chuyển hợp đồng mà phiếu còn đổi: giữ báo giá, báo lỗi', async () => {
      publish(detail('522', { status: 'confirmed' }));
      await inboundSync.run(tenantId);
      const quote = await quoteOf('522');
      await handle.pool.query(`UPDATE crm_schema.quotes SET converted_at = now() WHERE id = $1`, [quote.id]);
      publish(detail('522', { status: 'cancelled' }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ receiveFailed: 1 });
      expect((await inboundRow('522')).error).toContain('đã chuyển thành hợp đồng');
      expect((await quoteOf('522')).status).toBe('ACCEPTED');
    });

    it('bản 1 bỏ dở chưa có đơn giá, bản 2 đủ: bản 2 thành báo giá; bản 1 xong sau không tạo thêm, được chốt thì báo lỗi', async () => {
      const unpriced = [{ plantName: 'NM', voltageKv: null, deviceName: 'MC', indicators: [{ priceCode: 'MC-01', categoryName: 'Đo thời gian', quantity: 1, unitPrice: null }] }];
      // Danh sách thay đổi xếp theo lần đổi cuối: bản 2 có thể đứng trước bản 1.
      publish(detail('524', { rootId: '523', versionNo: 2, scopeName: 'Bản hai' }), detail('523', { scopeName: 'Bản một', devices: unpriced }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 1, receiveFailed: 1 });
      const second = await quoteOf('524');
      expect(second).toMatchObject({ status: 'DRAFT', quoteName: 'Bản hai' });
      publish(detail('523', { scopeName: 'Bản một' }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ received: 0, receiveFailed: 0 });
      expect((await inboundRow('523')).quote_id).toBe(second.id);
      expect(await linkedQuotes('Bản một')).toBe(0);
      publish(detail('523', { scopeName: 'Bản một', status: 'confirmed' }));
      expect(await inboundSync.run(tenantId)).toMatchObject({ receiveFailed: 1 });
      expect((await inboundRow('523')).error).toContain('bản mới hơn');
      expect((await quoteOf('524')).status).toBe('DRAFT');
    });

    it('phiếu tạo trước lúc bật hoặc gửi từ ERP thì không sang; phiếu bị xoá thì báo giá thành Khách từ chối', async () => {
      hub.details.set('508', detail('508'));
      hub.changePages.push({
        items: [change({ volumeListId: '508', createdAt: '2020-01-01T00:00:00.000Z' }), change({ volumeListId: '509', externalRef: 'BG9999999' })],
        cursor: '900:0',
        hasMore: false,
      });
      await inboundSync.run(tenantId);
      expect(await inboundRow('508')).toBeUndefined();
      expect(await inboundRow('509')).toBeUndefined();

      hub.details.delete('503');
      hub.details.delete('504');
      hub.changePages.push({ items: [change({ volumeListId: '504', rootVolumeListId: '503', versionNo: 2, deleted: true })], cursor: '901:0', hasMore: false });
      await inboundSync.run(tenantId);
      expect((await quoteOf('504')).status).toBe('DECLINED');
    });
  });
});
