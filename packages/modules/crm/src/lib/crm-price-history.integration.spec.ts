import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { QuoteStatus } from '@enterprise-platform/contracts-crm';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { PostgresQuoteFormStore, QUOTE_PRICE_HISTORY_SETTING_AUDIT_ENTITY, QUOTE_PRICE_HISTORY_SETTING_KEY } from './infrastructure/postgres-quote-form.store.js';
import { PostgresQuoteStore } from './infrastructure/postgres-quote.store.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;
const TENANT = 't1';
const SALES_A = randomUUID();
const SALES_B = randomUUID();

/** Ngày thứ `day` của tháng 12/2026. */
const on = (day: number) => `2026-12-${String(day).padStart(2, '0')}T02:00:00.000Z`;

integration('Gợi ý giá bán: quy tắc lấy giá (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  let store: PostgresQuoteStore;
  /** Mỗi case dùng khách và mặt hàng riêng nên không lẫn dữ liệu nhau. */
  let X: string;
  let Y: string;
  let H: string;
  let sequence = 0;

  const insert = async (sql: string, values: unknown[]): Promise<string> => (await handle.pool.query<{ id: string }>(`${sql} RETURNING id`, values)).rows[0].id;
  const customer = (name: string) => insert(`INSERT INTO crm_schema.customers (code, name, owner_user_id) VALUES ($1, $2, $3)`, [`KH-${++sequence}`, name, SALES_A]);

  interface VersionSeed {
    readonly status: QuoteStatus;
    readonly prices: readonly (number | [material: string, price: number])[];
    readonly sentAt?: string;
    readonly respondedAt?: string;
    readonly orderDiscount?: number;
  }
  async function quote(code: string, customerId: string, versions: readonly VersionSeed[]): Promise<string> {
    const id = await insert(
      `INSERT INTO crm_schema.quotes (code, customer_id, owner_user_id, status, current_version) VALUES ($1, $2, $3, $4, $5)`,
      [`${code}-${++sequence}`, customerId, SALES_B, versions[versions.length - 1].status, versions.length],
    );
    for (const [index, seed] of versions.entries()) {
      const versionId = await insert(
        `INSERT INTO crm_schema.quote_versions (quote_id, version_no, status, sent_at, responded_at, order_discount_total) VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, index + 1, seed.status, seed.sentAt ?? null, seed.respondedAt ?? null, seed.orderDiscount ?? 0],
      );
      await lines('quote_lines', 'version_id', versionId, seed.prices);
    }
    return id;
  }
  async function lines(table: 'quote_lines' | 'sales_order_lines', parent: string, parentId: string, prices: VersionSeed['prices']) {
    for (const [index, entry] of prices.entries()) {
      const [material, price] = typeof entry === 'number' ? [H, entry] : entry;
      await handle.pool.query(
        `INSERT INTO crm_schema.${table} (${parent}, line_no, material_id, material_code, material_name, unit, quantity, list_price, price_source,
           unit_price, gross_amount, discount_amount, vat_rate, line_amount, vat_amount, line_total)
         VALUES ($1, $2, $3, 'H', 'Mặt hàng H', 'Cái', 5, 999, 'STANDARD_LIST', $4, 0, 0, 10, 0, 0, 0)`,
        [parentId, index + 1, material, price],
      );
    }
  }
  async function order(
    code: string,
    customerId: string,
    status: string,
    price: number,
    confirmedAt: string | null,
    link: { source: 'DIRECT' | 'QUOTE' | 'CONTRACT'; quoteId?: string; contractId?: string } = { source: 'DIRECT' },
  ) {
    const id = await insert(
      `INSERT INTO crm_schema.sales_orders (code, source, customer_id, quote_id, contract_id, status, owner_user_id, order_date, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '2026-12-01', $8)`,
      [`${code}-${++sequence}`, link.source, customerId, link.quoteId ?? null, link.contractId ?? null, status, SALES_B, confirmedAt],
    );
    await lines('sales_order_lines', 'order_id', id, [price]);
  }
  const contract = (customerId: string, quoteId: string | null) =>
    insert(`INSERT INTO crm_schema.contracts (code, type, customer_id, quote_id, title, valid_from, owner_user_id) VALUES ($1, 'SALE', $2, $3, 'HĐ', '2026-01-01', $4)`, [
      `HD-${++sequence}`, customerId, quoteId, SALES_A,
    ]);
  const history = (quoteId: string = randomUUID(), system = true) => store.priceHistory(TENANT, { quoteId, customerId: X, materialId: H, system });
  const prices = (items: readonly { unitPrice: number }[]) => items.map((item) => item.unitPrice);

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    store = new PostgresQuoteStore(handle.database);
  }, 120_000);
  afterAll(async () => {
    await handle?.drop();
  }, 60_000);
  beforeEach(async () => {
    H = randomUUID();
    [X, Y] = [await customer('Khách X'), await customer('Khách Y')];
  });

  it('BE-08: bảng ví dụ của decision', async () => {
    await quote('BG-A', X, [{ status: 'SUPERSEDED', prices: [100], sentAt: on(1) }, { status: 'SENT', prices: [110], sentAt: on(2) }]);
    await quote('BG-B', X, [{ status: 'DRAFT', prices: [999] }]);
    await order('O1', X, 'CONFIRMED', 140, on(5));
    const c = await quote('BG-C', Y, [{ status: 'ACCEPTED', prices: [120], sentAt: on(2), respondedAt: on(3) }]);
    await order('O2', Y, 'CONFIRMED', 120, on(4), { source: 'QUOTE', quoteId: c });
    await order('O3', Y, 'CANCELLED', 150, on(6));
    const found = await history();
    expect(found.customer).toEqual([
      expect.objectContaining({ source: 'ORDER', unitPrice: 140, closed: true, orderDiscounted: false, at: on(5), customerName: 'Khách X', ownerUserId: SALES_B }),
      expect.objectContaining({ source: 'QUOTE', unitPrice: 110, closed: false, at: on(2), quantity: 5, unit: 'Cái' }),
    ]);
    expect(found.customer[1].code).toMatch(/^BG-A/);
    expect(found.system.map((item) => [item.unitPrice, item.customerName, item.at])).toEqual([
      [140, 'Khách X', on(5)],
      [120, 'Khách Y', on(3)],
    ]);
    await expect(history(undefined, false)).resolves.toMatchObject({ system: [] });
  });

  it('BE-09: mỗi nhóm tối đa 3 giá, trộn báo giá với đơn, mới nhất trước', async () => {
    for (const day of [1, 3, 5]) await quote('BG', X, [{ status: 'ACCEPTED', prices: [day], sentAt: on(1), respondedAt: on(day) }]);
    for (const day of [2, 4]) await order('O', X, 'DONE', day, on(day));
    const found = await history();
    expect(prices(found.customer)).toEqual([5, 4, 3]);
    expect(prices(found.system)).toEqual([5, 4, 3]);
  });

  it('BE-10: đã gửi rồi bị từ chối, hết hạn, thay thế: có ở nhóm khách này, không có ở nhóm hệ thống', async () => {
    await quote('BG', X, [{ status: 'DECLINED', prices: [1], sentAt: on(1), respondedAt: on(9) }]);
    await quote('BG', X, [{ status: 'EXPIRED', prices: [2], sentAt: on(2) }]);
    // Bản đã gửi bị bản Nháp mới thay thế: vẫn lấy bản đã gửi.
    await quote('BG', X, [{ status: 'SUPERSEDED', prices: [3], sentAt: on(3) }, { status: 'DRAFT', prices: [999] }]);
    const found = await history();
    expect(prices(found.customer)).toEqual([3, 2, 1]);
    expect(found.customer.every((item) => !item.closed)).toBe(true);
    expect(found.system).toEqual([]);
  });

  it('BE-11: chưa từng gửi mà thành Khách từ chối (cơ hội Thua) thì không tính', async () => {
    await quote('BG', X, [{ status: 'DECLINED', prices: [1], respondedAt: on(1) }]);
    await expect(history()).resolves.toEqual({ customer: [], system: [] });
  });

  it('báo giá từ Testinghub đã chốt mà không có ngày gửi vẫn tính', async () => {
    await quote('BG', X, [{ status: 'ACCEPTED', prices: [7], respondedAt: on(1) }]);
    const found = await history();
    expect([prices(found.customer), prices(found.system)]).toEqual([[7], [7]]);
  });

  it('BE-12: bỏ báo giá đang lập, đơn từ hợp đồng gắn báo giá, đơn Nháp và chờ duyệt hạn mức; đơn từ hợp đồng không gắn báo giá thì tính', async () => {
    const editing = await quote('BG', X, [{ status: 'ACCEPTED', prices: [1], sentAt: on(1), respondedAt: on(1) }, { status: 'DRAFT', prices: [2] }]);
    await order('O', X, 'CONFIRMED', 3, on(3), { source: 'CONTRACT', contractId: await contract(X, editing) });
    await order('O', X, 'DRAFT', 4, null);
    await order('O', X, 'CREDIT_PENDING', 5, null);
    await order('O', X, 'CONFIRMED', 6, on(6), { source: 'CONTRACT', contractId: await contract(X, null) });
    const found = await history(editing);
    expect([prices(found.customer), prices(found.system)]).toEqual([[6], [6]]);
  });

  it('BE-13: nhiều dòng cùng mặt hàng thì lấy dòng đầu; có chiết khấu tổng đơn thì đánh dấu; bản mới nhất không có mặt hàng thì không lùi về bản cũ', async () => {
    await quote('BG', X, [{ status: 'ACCEPTED', prices: [[randomUUID(), 1], 11, 12], sentAt: on(2), respondedAt: on(2), orderDiscount: 50 }]);
    await quote('BG', X, [{ status: 'SUPERSEDED', prices: [30], sentAt: on(3) }, { status: 'SENT', prices: [[randomUUID(), 31]], sentAt: on(4) }]);
    const found = await history();
    for (const group of [found.customer, found.system]) expect(group).toEqual([expect.objectContaining({ unitPrice: 11, orderDiscounted: true })]);
  });

  it('BE-16: lưu mức hiển thị, đọc lại, có nhật ký; giá trị hỏng coi như chưa cấu hình', async () => {
    const form = new PostgresQuoteFormStore(handle.database);
    await expect(form.priceHistoryVisibility(TENANT)).resolves.toBeUndefined();
    await form.savePriceHistoryVisibility(TENANT, 'FULL', SALES_A);
    await form.savePriceHistoryVisibility(TENANT, 'OFF', SALES_A);
    await expect(form.priceHistoryVisibility(TENANT)).resolves.toBe('OFF');
    const audit = await handle.pool.query(`SELECT 1 FROM crm_schema.audit_log WHERE entity_type = $1`, [QUOTE_PRICE_HISTORY_SETTING_AUDIT_ENTITY]);
    expect(audit.rowCount).toBe(2);
    for (const broken of ['{"systemVisibility":"x"}', 'null', '[]']) {
      await handle.pool.query(`UPDATE crm_schema.settings SET value = $2::jsonb WHERE key = $1`, [QUOTE_PRICE_HISTORY_SETTING_KEY, broken]);
      await expect(form.priceHistoryVisibility(TENANT)).resolves.toBeUndefined();
    }
  });

  it('BE-18: chạy lại migration không lỗi, có đủ hai chỉ mục', async () => {
    await handle.pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/crm/0046-price-history-indexes.sql'), 'utf8'));
    const found = await handle.pool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'crm_schema' AND tablename IN ('quote_lines', 'sales_order_lines') AND indexname LIKE '%_material' ORDER BY 1`);
    expect(found.rows.map((row) => row.indexname)).toEqual(['ix_crm_quote_lines_material', 'ix_crm_sales_order_lines_material']);
  });
});
