import { randomUUID } from 'node:crypto';
import { CRM_NO_CAPABILITIES, type SaveQuoteVolumePartRequest } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './application/crm-actor.js';
import { CustomerService } from './application/customer.service.js';
import { CrmDataScopeService } from './application/data-scope.js';
import type { CatalogMaterial, CatalogReader } from './application/pricing-store.port.js';
import type { ProcedureClient } from './application/quote-store.port.js';
import { QuoteService } from './application/quote.service.js';
import { QuoteVolumeService } from './application/quote-volume.service.js';
import type { TestinghubProposal } from './domain/quote-volume.js';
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
import { PostgresQuoteDocumentStore } from './infrastructure/postgres-quote-document.store.js';
import { PostgresQuoteVolumeStore } from './infrastructure/postgres-quote-volume.store.js';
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

/** Testinghub giả: một phiếu mỗi `external_ref`, báo giá xoá thì gỡ phiếu, danh sách thay đổi đặt trước. */
class FakeTestinghub implements TestinghubClient {
  readonly imports: TestinghubVolumePayload[] = [];
  readonly byRef = new Map<string, string>();
  /** Lỗi 400 của lần nhập kế tiếp. */
  rejectNext: string | null = null;
  /** Chạy trước khi trả lời lần nhập kế tiếp (báo giá đổi trong lúc đang gửi). */
  duringNext: (() => Promise<unknown>) | null = null;
  available = true;
  private nextId = 100;
  changePages: TestinghubChangesPage[] = [];
  readonly cursorsAsked: (string | null)[] = [];
  readonly details = new Map<string, TestinghubVolumeDetail>();

  /** Danh mục loại thiết bị; rỗng là bản Testinghub chưa nhận đề xuất. */
  types: string[] | null = null;
  async deviceTypes(): Promise<string[] | null> {
    if (!this.available) throw new TestinghubUnavailableError('Không kết nối được Testinghub: ECONNREFUSED');
    return this.types;
  }

  async volumeList(id: string): Promise<TestinghubVolumeDetail | null> {
    if (!this.available) throw new TestinghubUnavailableError('Không kết nối được Testinghub: ECONNREFUSED');
    return this.details.get(id) ?? null;
  }

  async importVolumeList(payload: TestinghubVolumePayload): Promise<TestinghubImported> {
    if (!this.available) throw new TestinghubUnavailableError('Không kết nối được Testinghub: ECONNREFUSED');
    this.imports.push(payload);
    const during = this.duringNext;
    this.duringNext = null;
    await during?.();
    const reject = this.rejectNext;
    this.rejectNext = null;
    if (reject) throw new TestinghubRejectedError(400, reject);
    const existing = this.byRef.get(payload.external_ref) ?? null;
    if (payload.quote_state === 'deleted') {
      this.byRef.delete(payload.external_ref);
      return { created: false, volumeListId: existing, volumeStatus: 'deleted' };
    }
    if (existing) return { created: false, volumeListId: existing, volumeStatus: 'draft' };
    const id = String(this.nextId++);
    this.byRef.set(payload.external_ref, id);
    return { created: true, volumeListId: id, volumeStatus: 'draft' };
  }

  /** Các lần gửi của một báo giá. */
  of(quoteId: string): TestinghubVolumePayload[] {
    return this.imports.filter((payload) => payload.external_ref === quoteId);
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

const IDLE = { sent: 0, updated: 0, removed: 0, rejected: 0, statusChanges: 0, received: 0, receiveFailed: 0, error: null };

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
    sync = new TestinghubSync(handle.database, testinghub, { baseUrl: 'http://testinghub.test/api/v1', token: 'thk_x', tenantId });
    // Lượt đầu ghi mốc bật đồng bộ: báo giá lập trước mốc này không gửi.
    expect(await sync.run(tenantId)).toEqual(IDLE);
  }, 120_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  const newQuote = (quoteName = 'Thí nghiệm định kỳ 2027') => quotes.create(nv1, { customerId, priceListId, quoteName });

  /** Báo giá hai dòng, khách đã chấp nhận. */
  async function acceptedQuote() {
    const created = await newQuote();
    let current = await quotes.addLines(nv1, created.id, 1, {
      revision: created.version.revision,
      lines: [
        { materialId: MBA, quantity: 2, plantName: 'NMĐ Tân An', voltageKv: 110, deviceName: 'MBA T1' },
        { materialId: TRAVEL, quantity: 1 },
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

  describe('đề xuất nhà máy, thiết bị, hạng mục', () => {
    const volumes = () =>
      new QuoteVolumeService(new PostgresQuoteVolumeStore(handle.database), new PostgresQuoteDocumentStore(handle.database), new CrmDataScopeService({ snapshot: async () => ORGANIZATION }));
    const lastProposal = (quoteId: string) => (testinghub.of(quoteId).at(-1) as { proposal?: TestinghubProposal | null }).proposal;
    const refreshTypes = () => handle.pool.query(`UPDATE crm_schema.external_sync_state SET device_types_at = NULL`);
    const attach = async (quoteId: string, fileName: string) => {
      const { rows } = await handle.pool.query<{ id: string }>(
        `INSERT INTO crm_schema.documents (entity_type, entity_id, name, audience, current_version_no, created_by) VALUES ('quote', $1, $2, 'customer', 1, $3) RETURNING id`,
        [quoteId, fileName, NV1],
      );
      await handle.pool.query(
        `INSERT INTO crm_schema.document_versions (document_id, version_no, object_key, file_name, content_type, uploaded_at, created_by) VALUES ($1, 1, $2, $3, 'application/octet-stream', now(), $4)`,
        [rows[0].id, `k/${rows[0].id}`, fileName, NV1],
      );
      return rows[0].id;
    };
    const reading = (part: number, parts: number, plant: string, names: string[]) =>
      ({
        versionNo: 1,
        part,
        reading: { status: 'ready', part, parts, fields: {}, sections: { devices: [{ kind: 'plant', fields: { name: plant }, children: names.map((name) => ({ kind: 'device', found: true, fields: { name, quantity: '2' } })) }] } },
      }) as unknown as SaveQuoteVolumePartRequest;

    afterAll(async () => {
      testinghub.types = null;
      await refreshTypes();
      await sync.run(tenantId);
    });

    it('Testinghub chưa nhận đề xuất: không gửi ô đề xuất, màn báo giá không đọc tệp', async () => {
      const quote = await newQuote('Chưa nhận');
      await sync.run(tenantId);
      expect(testinghub.of(quote.id)[0]).not.toHaveProperty('proposal');
      expect(await volumes().files(nv1, quote.id)).toEqual({ enabled: false, files: [] });
    });

    it('đọc xong tệp thì gửi sang; bỏ qua, thay phiên bản, xoá tệp thì gửi lại', async () => {
      testinghub.types = ['Máy cắt', 'Máy biến áp'];
      await refreshTypes();
      const quote = await newQuote('Có tệp');
      expect(await sync.run(tenantId)).toMatchObject({ error: null });
      expect(lastProposal(quote.id)).toBeNull();

      const documentId = await attach(quote.id, 'Khối lượng.xlsx');
      const other = await attach(quote.id, 'ghi chú.txt');
      expect(other).toBeTruthy();
      const before = await volumes().files(nv1, quote.id);
      expect(before).toMatchObject({ enabled: true, files: [{ documentId, status: 'PENDING', next: { part: 1, params: { deviceTypes: ['Máy cắt', 'Máy biến áp'] } } }] });
      await volumes().savePart(nv1, quote.id, documentId, reading(1, 2, 'NM A', ['MC1']));
      // Mới đọc một nửa: chưa gửi gì.
      const calls = testinghub.of(quote.id).length;
      await sync.run(tenantId);
      expect(testinghub.of(quote.id)).toHaveLength(calls);
      // Hai người gửi cùng một phần cùng lúc: ghi một lần.
      const twice = await Promise.all([1, 2].map(() => volumes().savePart(nv1, quote.id, documentId, reading(2, 2, 'NM A', ['MC2']))));
      expect(twice[1].files[0]).toMatchObject({ status: 'READY', plantCount: 1, deviceCount: 2 });

      expect(await sync.run(tenantId)).toMatchObject({ updated: 1 });
      expect(lastProposal(quote.id)).toEqual({ files: ['Khối lượng.xlsx'], plants: [{ name: 'NM A', devices: [expect.objectContaining({ name: 'MC1', quantity: 2 }), expect.objectContaining({ name: 'MC2' })] }] });
      expect(await sync.run(tenantId)).toEqual(IDLE);

      await volumes().setIgnored(nv1, quote.id, documentId, { versionNo: 1, ignored: true });
      await sync.run(tenantId);
      expect(lastProposal(quote.id)).toBeNull();
      await volumes().setIgnored(nv1, quote.id, documentId, { versionNo: 1, ignored: false });
      await sync.run(tenantId);
      expect(lastProposal(quote.id)?.plants).toHaveLength(1);

      await handle.pool.query(`DELETE FROM crm_schema.documents WHERE id = $1`, [documentId]);
      await sync.run(tenantId);
      expect(lastProposal(quote.id)).toBeNull();
    });

    it('phiên bản mới của tệp thì đọc lại từ đầu', async () => {
      const quote = await newQuote('Phiên bản');
      const documentId = await attach(quote.id, 'KL.pdf');
      await volumes().savePart(nv1, quote.id, documentId, reading(1, 1, 'NM A', ['MC1']));
      await handle.pool.query(
        `INSERT INTO crm_schema.document_versions (document_id, version_no, object_key, file_name, content_type, uploaded_at, created_by) VALUES ($1, 2, $2, 'KL 2.pdf', 'application/pdf', now(), $3)`,
        [documentId, `k2/${documentId}`, NV1],
      );
      await handle.pool.query(`UPDATE crm_schema.documents SET current_version_no = 2 WHERE id = $1`, [documentId]);
      expect((await volumes().files(nv1, quote.id)).files[0]).toMatchObject({ versionNo: 2, status: 'PENDING', readParts: 0, deviceCount: 0 });
      await expect(volumes().savePart(nv1, quote.id, documentId, reading(1, 1, 'NM A', ['MC9']))).rejects.toMatchObject({ code: 'QUOTE_VOLUME_FILE_CHANGED' });
      await sync.run(tenantId);
      expect(lastProposal(quote.id)).toBeNull();
      const after = await volumes().savePart(nv1, quote.id, documentId, { ...reading(1, 1, 'NM B', ['MC2']), versionNo: 2 });
      expect(after.files[0]).toMatchObject({ status: 'READY', deviceCount: 1 });
      await sync.run(tenantId);
      expect(lastProposal(quote.id)).toMatchObject({ files: ['KL 2.pdf'], plants: [{ name: 'NM B' }] });
    });

    it('chỉ có cột Thiết bị vẫn thành đề xuất; phiếu đã chốt thì thôi đọc', async () => {
      const quote = await acceptedQuote();
      await sync.run(tenantId);
      expect(lastProposal(quote.id)).toMatchObject({ files: [], plants: [{ name: 'NMĐ Tân An', devices: [{ name: 'MBA T1', voltage_kv: 110, quantity: 2, tests: ['Đo điện trở cách điện MBA'] }] }] });
      await handle.pool.query(`UPDATE crm_schema.quotes SET external_status = 'confirmed' WHERE id = $1`, [quote.id]);
      expect(await volumes().files(nv1, quote.id)).toEqual({ enabled: false, files: [] });
    });

    it('xoá báo giá đang có tệp đã đọc không lỗi', async () => {
      const quote = await newQuote('Xoá');
      const documentId = await attach(quote.id, 'KL.xlsx');
      await volumes().savePart(nv1, quote.id, documentId, reading(1, 1, 'NM A', ['MC1']));
      await handle.pool.query(`DELETE FROM crm_schema.quotes WHERE id = $1`, [quote.id]);
      expect((await handle.pool.query(`SELECT 1 FROM crm_schema.quote_volume_readings WHERE document_id = $1`, [documentId])).rows).toEqual([]);
    });
  });

  it('vừa lập báo giá, còn Nháp và chưa có dòng: tạo phiếu ngay, ghi id phiếu và lịch sử; lượt sau không gọi lại', async () => {
    await sync.run(tenantId);
    const created = await newQuote('THỌ DEMO');
    expect(await sync.run(tenantId)).toEqual({ ...IDLE, sent: 1 });
    expect(testinghub.of(created.id)).toEqual([
      expect.objectContaining({
        external_ref: created.id,
        quote_state: 'open',
        volume_code: created.code,
        customer_name: 'Công ty Điện lực A',
        scope_name: 'THỌ DEMO',
        volume_note: null,
      }),
    ]);
    const row = await quoteRow(created.id);
    expect(row).toMatchObject({ external_system: 'testinghub', external_id: testinghub.byRef.get(created.id), external_origin: 'ERP', external_status: 'draft', external_error: null });
    const detail = await quotes.get(nv1, created.id);
    expect(detail.status).toBe('DRAFT');
    expect(detail.external).toMatchObject({ system: 'testinghub', externalId: row.external_id, origin: 'ERP', externalStatus: 'draft', error: null });
    expect(detail.history.some((entry) => entry.action === 'testinghub-sent')).toBe(true);

    expect(await sync.run(tenantId)).toEqual(IDLE);
    expect(testinghub.of(created.id)).toHaveLength(1);
  });

  it('báo giá đổi thì phiếu ghi lại một lần: dòng dịch vụ mã lạ với Testinghub, đổi tên khách; cùng một phiếu', async () => {
    const created = await newQuote();
    await sync.run(tenantId);
    const externalId = (await quoteRow(created.id)).external_id;
    await quotes.addLines(nv1, created.id, 1, {
      revision: created.version.revision,
      lines: [
        { materialId: TRAVEL, quantity: 1 },
        { materialId: MC, quantity: 3, plantName: 'NMĐ Tân An', voltageKv: 110, deviceName: 'MC 171' },
      ],
    });
    expect(await sync.run(tenantId)).toEqual({ ...IDLE, updated: 1 });
    expect(testinghub.of(created.id).at(-1)).toMatchObject({
      volume_note: [
        '1. Phí công tác (CONG-TAC): 1 Chuyến',
        '2. Đo thời gian máy cắt (MC-01): 3 Lần – NMĐ Tân An · 110 kV · MC 171',
        'Tổng tiền: 6.500.000 đ',
      ].join('\n'),
    });
    expect(await quoteRow(created.id)).toMatchObject({ external_id: externalId, external_error: null });
    expect(await sync.run(tenantId)).toEqual(IDLE);

    await handle.pool.query(`UPDATE crm_schema.customers SET name = 'Công ty Điện lực B', updated_at = now() WHERE id = $1`, [customerId]);
    expect((await sync.run(tenantId))?.updated).toBeGreaterThanOrEqual(1);
    expect(testinghub.of(created.id).at(-1)).toMatchObject({ customer_name: 'Công ty Điện lực B' });
    await handle.pool.query(`UPDATE crm_schema.customers SET name = 'Công ty Điện lực A', updated_at = now() WHERE id = $1`, [customerId]);
    await sync.run(tenantId);
  });

  it('giao dịch sửa báo giá ghi xong sau lúc job đọc vẫn được gửi ở lượt sau', async () => {
    const created = await newQuote('Tên cũ');
    const slow = await handle.pool.connect();
    try {
      await slow.query('BEGIN');
      await slow.query(`UPDATE crm_schema.quote_versions SET quote_name = 'Tên mới', updated_at = now() WHERE quote_id = $1`, [created.id]);
      // Phiên bản đang bị giao dịch kia giữ khoá nên chỉ ghi được sau khi nó xong: cho nó xong trong lúc đang gửi.
      testinghub.duringNext = () => slow.query('COMMIT');
      expect(await sync.run(tenantId)).toMatchObject({ sent: 1 });
    } finally {
      slow.release();
    }
    expect(testinghub.of(created.id).at(-1)).toMatchObject({ scope_name: 'Tên cũ' });
    expect(await sync.run(tenantId)).toMatchObject({ updated: 1 });
    expect(testinghub.of(created.id).at(-1)).toMatchObject({ scope_name: 'Tên mới' });
  });

  it('gửi duyệt, gửi khách, chấp nhận không tạo thêm phiếu; phiên bản mới ghi vào phiếu cũ', async () => {
    const accepted = await acceptedQuote();
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1 });
    expect(await sync.run(tenantId)).toEqual(IDLE);
    expect(testinghub.of(accepted.id)).toHaveLength(1);
    const linked = await quoteRow(accepted.id);

    const sentQuote = await newQuote('Bản đầu');
    let current = await quotes.addLines(nv1, sentQuote.id, 1, { revision: sentQuote.version.revision, lines: [{ materialId: TRAVEL, quantity: 1 }] });
    current = await quotes.submit(nv1, current.id, 1, { revision: current.version.revision });
    current = await quotes.send(nv1, current.id, 1, { revision: current.version.revision });
    await sync.run(tenantId);
    const before = await quoteRow(sentQuote.id);
    const next = await quotes.addLine(nv1, current.id, 1, { revision: current.version.revision, materialId: MBA, quantity: 1 });
    expect(next.currentVersion).toBe(2);
    expect(await sync.run(tenantId)).toMatchObject({ sent: 0, updated: 1 });
    expect(await quoteRow(sentQuote.id)).toMatchObject({ external_id: before.external_id });
    expect(before.external_id).not.toBe(linked.external_id);
  });

  it('khách từ chối: báo Testinghub huỷ phiếu; hoàn tác từ chối: mở lại', async () => {
    const created = await newQuote();
    let current = await quotes.addLines(nv1, created.id, 1, { revision: created.version.revision, lines: [{ materialId: TRAVEL, quantity: 1 }] });
    current = await quotes.submit(nv1, current.id, 1, { revision: current.version.revision });
    current = await quotes.send(nv1, current.id, 1, { revision: current.version.revision });
    await sync.run(tenantId);
    current = await quotes.decline(nv1, current.id, 1, { revision: current.version.revision, reason: 'Giá cao' });
    expect(await sync.run(tenantId)).toMatchObject({ updated: 1 });
    expect(testinghub.of(created.id).at(-1)).toMatchObject({ quote_state: 'declined' });
    await quotes.reopen(nv1, current.id, 1, { revision: current.version.revision, reason: 'Bấm nhầm' });
    expect(await sync.run(tenantId)).toMatchObject({ updated: 1 });
    expect(testinghub.of(created.id).at(-1)).toMatchObject({ quote_state: 'open' });
  });

  it('BE-07: hoàn tác chấp nhận được tới khi phiếu bên Testinghub đã chốt', async () => {
    const accepted = await acceptedQuote();
    await sync.run(tenantId);
    let current = await quotes.reopen(nv1, accepted.id, 1, { revision: accepted.version.revision, reason: 'Bấm nhầm' });
    current = await quotes.accept(nv1, accepted.id, 1, { revision: current.version.revision });
    await handle.pool.query(`UPDATE crm_schema.quotes SET external_status = 'confirmed' WHERE id = $1`, [accepted.id]);
    await expect(quotes.reopen(nv1, accepted.id, 1, { revision: current.version.revision, reason: 'Bấm nhầm' })).rejects.toMatchObject({
      statusCode: 409,
      code: 'QUOTE_REOPEN_EXTERNAL',
    });
    const count = testinghub.imports.length;
    await handle.pool.query(`UPDATE crm_schema.quotes SET updated_at = now() WHERE id = $1`, [accepted.id]);
    await handle.pool.query(`UPDATE crm_schema.quote_versions SET note = 'đổi sau khi chốt', updated_at = now() WHERE quote_id = $1`, [accepted.id]);
    await sync.run(tenantId);
    expect(testinghub.imports).toHaveLength(count);
  });

  it('xoá báo giá: gỡ phiếu một lần; báo giá chưa từng sang thì thôi; xoá đúng lúc đang gửi thì không để phiếu mồ côi', async () => {
    const admin: CrmActor = { ...nv1, canDeleteQuote: true };
    const sentQuote = await newQuote('Sẽ xoá');
    await sync.run(tenantId);
    await quotes.remove(admin, sentQuote.id);
    const neverSent = await newQuote('Xoá trước khi sang');
    await quotes.remove(admin, neverSent.id);
    expect(await sync.run(tenantId)).toEqual({ ...IDLE, removed: 1 });
    expect(testinghub.of(sentQuote.id).at(-1)).toEqual({ external_ref: sentQuote.id, quote_state: 'deleted' });
    expect(testinghub.of(neverSent.id)).toHaveLength(0);
    expect(await sync.run(tenantId)).toEqual(IDLE);

    const raced = await newQuote('Xoá lúc đang gửi');
    testinghub.duringNext = () => quotes.remove(admin, raced.id);
    expect(await sync.run(tenantId)).toMatchObject({ sent: 0, error: null });
    expect(testinghub.byRef.has(raced.id)).toBe(false);
  });

  it('Testinghub từ chối: ghi lý do lên báo giá, một giờ sau hoặc khi báo giá đổi thì gửi lại', async () => {
    const created = await newQuote();
    testinghub.rejectNext = 'customer_name should not be empty';
    expect(await sync.run(tenantId)).toMatchObject({ sent: 0, rejected: 1, error: null });
    expect(await quoteRow(created.id)).toMatchObject({ external_id: null, external_error: 'Testinghub từ chối phiếu: customer_name should not be empty.' });
    expect((await quotes.get(nv1, created.id)).external).toMatchObject({ externalId: null, error: expect.stringContaining('customer_name') });
    await sync.run(tenantId);
    expect(testinghub.of(created.id)).toHaveLength(1);
    await handle.pool.query(`UPDATE crm_schema.quotes SET external_error_at = now() - interval '2 hours' WHERE id = $1`, [created.id]);
    testinghub.rejectNext = 'lỗi nữa';
    expect(await sync.run(tenantId)).toMatchObject({ rejected: 1 });
    await quotes.addLines(nv1, created.id, 1, { revision: created.version.revision, lines: [{ materialId: TRAVEL, quantity: 1 }] });
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1, rejected: 0 });
    expect(await quoteRow(created.id)).toMatchObject({ external_id: expect.any(String), external_error: null, external_error_at: null });
  });

  it('không gọi được Testinghub: dừng lượt, ghi lỗi trạng thái job, báo giá không bị đánh lỗi; lượt sau gửi được', async () => {
    const created = await newQuote();
    testinghub.available = false;
    const failed = await sync.run(tenantId);
    expect(failed?.error).toContain('ECONNREFUSED');
    expect(await quoteRow(created.id)).toMatchObject({ external_id: null, external_error: null });
    const state = await handle.pool.query(`SELECT last_error FROM crm_schema.external_sync_state WHERE system = 'testinghub'`);
    expect(state.rows[0].last_error).toContain('ECONNREFUSED');
    testinghub.available = true;
    expect(await sync.run(tenantId)).toMatchObject({ sent: 1, error: null });
    const recovered = await handle.pool.query(`SELECT last_error FROM crm_schema.external_sync_state WHERE system = 'testinghub'`);
    expect(recovered.rows[0].last_error).toBeNull();
  });

  it('báo giá lập trước lúc bật đồng bộ thì không gửi, kể cả khi khách chấp nhận sau đó', async () => {
    const created = await newQuote();
    await handle.pool.query(`UPDATE crm_schema.quotes SET created_at = now() - interval '400 days' WHERE id = $1`, [created.id]);
    expect(await sync.run(tenantId)).toEqual(IDLE);
    expect(await quoteRow(created.id)).toMatchObject({ external_id: null, external_error: null });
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
