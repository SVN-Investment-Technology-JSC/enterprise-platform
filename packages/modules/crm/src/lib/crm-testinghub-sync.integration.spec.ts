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
import { TestinghubSync } from './infrastructure/testinghub-sync.js';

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
    expect(await sync.run(tenantId)).toEqual({ sent: 0, rejected: 0, statusChanges: 0, error: null });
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
    expect(first).toEqual({ sent: 1, rejected: 0, statusChanges: 0, error: null });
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
    expect(await sync.run(tenantId)).toEqual({ sent: 0, rejected: 0, statusChanges: 0, error: null });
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
});
