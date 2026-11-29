import {
  CRM_DELIVERY_ISSUE_CANCELLED,
  CRM_DELIVERY_ISSUED,
  CRM_DELIVERY_RETURN_CANCELLED,
  CRM_DELIVERY_RETURN_PENDING_WAREHOUSE,
  CRM_DELIVERY_RETURN_REQUESTED,
  CRM_DELIVERY_RETURNED,
} from '@enterprise-platform/contracts-crm';
import type { InventoryClient, IssueRequestStatus, OrderBalanceReader } from '../application/fulfillment.port.js';
import { CrmError } from '../domain/crm.error.js';
import type { CrmDatabase } from './crm.database.js';
import { DELIVERY_RETURN_OPERATION } from './delivery-returns.js';
import {
  applyIssueRequestCancelled,
  applyStockIssued,
  applyStockReturned,
  ISSUED_UNACCOUNTED_ACTION,
  ReversalBeforeOriginalError,
} from './inventory-events.js';
import { ISSUE_REQUEST_CANCEL_OPERATION, PostgresIntegrationRequests } from './integration-requests.js';
import { issuedPayload, reconcileIssueRequests, returnedPayload } from './issue-reconciliation.js';
import { PostgresSalesOrderStore } from './postgres-sales-order.store.js';

const TENANT = 't1';
const ORDER = '33333333-3333-4333-8333-333333333333';
const DELIVERY = '77777777-7777-4777-8777-777777777777';
const DOC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RETURN_DOC = 'eeeeeeee-1111-4eee-8eee-eeeeeeeeeeee';
const OWNER = '55555555-5555-4555-8555-555555555555';
const MATERIAL = '11111111-1111-4111-8111-111111111111';

interface DeliveryState {
  code: string;
  status: string;
  issue_document_id: string | null;
  issue_document_code: string | null;
  return_status: string | null;
  return_attempt: number;
  return_document_id: string | null;
  return_document_code: string | null;
}

/**
 * Cơ sở dữ liệu giả cho luồng xuất kho: giữ trạng thái đơn, đợt, nhật ký, outbox, lệnh gửi phân hệ khác; trả lời đúng
 * các câu lệnh mà handler dùng (khớp theo đoạn SQL), câu khác trả rỗng. Ghi lại mọi câu lệnh để kiểm cái không được
 * chạy (ghi công nợ, doanh số).
 */
class FakeSql {
  order = { code: 'DH2600001', status: 'DELIVERING', revision: 7, owner_user_id: OWNER };
  delivery: DeliveryState = {
    code: 'DH2600001-01',
    status: 'REQUESTED',
    issue_document_id: DOC,
    issue_document_code: 'PX001',
    return_status: null,
    return_attempt: 1,
    return_document_id: null,
    return_document_code: null,
  };
  /** Dòng đơn: đã giao bao nhiêu (để tính trạng thái đơn). */
  delivered = 0;
  /** Dòng đợt (hàng kho): đã giao bao nhiêu. */
  lineDelivered = 0;
  audit: { action: string; fromStatus: unknown; toStatus: unknown; metadata: Record<string, unknown>; reason: unknown }[] = [];
  outbox: { type: string; payload: Record<string, unknown> }[] = [];
  requests: { operation: string; key: string; payload: Record<string, unknown> }[] = [];
  claimed = new Set<string>();
  statements: string[] = [];

  async query(text: string, values: unknown[] = []): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    this.statements.push(text);
    const rows = (list: Record<string, unknown>[]) => ({ rows: list, rowCount: list.length });
    if (/^SELECT order_id FROM crm_schema\.delivery_plans WHERE id = \$1/.test(text)) return rows(values[0] === DELIVERY ? [{ order_id: ORDER }] : []);
    if (/SELECT code, status, revision, owner_user_id FROM crm_schema\.sales_orders WHERE id = \$1 FOR UPDATE/.test(text)) return rows([{ ...this.order }]);
    if (/SELECT code, status, issue_document_id, issue_document_code FROM crm_schema\.delivery_plans/.test(text)) return rows([{ ...this.delivery }]);
    if (/FROM crm_schema\.delivery_plans d\s+JOIN crm_schema\.sales_orders o ON o\.id = d\.order_id\s+WHERE d\.id = \$1\s+FOR UPDATE OF d/.test(text)) {
      return rows([{ id: DELIVERY, order_id: ORDER, order_code: this.order.code, owner_user_id: this.order.owner_user_id, ...this.delivery }]);
    }
    if (/SET return_status = 'REQUESTED', return_requested_at = now\(\), return_attempt = \$2/.test(text)) {
      this.delivery = { ...this.delivery, return_status: 'REQUESTED', return_attempt: Number(values[1]), return_document_id: null, return_document_code: null };
      return rows([]);
    }
    if (/UPDATE crm_schema\.delivery_plans SET return_document_id = \$2, return_document_code = \$3/.test(text)) {
      this.delivery = { ...this.delivery, return_document_id: String(values[1]), return_document_code: String(values[2]) };
      return rows([]);
    }
    if (/SET return_status = NULL/.test(text)) {
      this.delivery = { ...this.delivery, return_status: null, return_attempt: this.delivery.return_attempt + 1 };
      return rows([]);
    }
    if (/SET return_status = 'CANCELLED'/.test(text)) {
      this.delivery = { ...this.delivery, return_status: 'CANCELLED' };
      return rows([]);
    }
    if (/SET return_status = 'POSTED', return_document_id = \$2/.test(text)) {
      this.delivery = { ...this.delivery, return_status: 'POSTED', return_document_id: String(values[1]), return_document_code: (values[2] as string | null) ?? this.delivery.return_document_code };
      return rows([]);
    }
    if (/UPDATE crm_schema\.delivery_plans SET status = 'REVERSED'/.test(text)) {
      this.delivery = { ...this.delivery, status: 'REVERSED' };
      return rows([]);
    }
    if (/COALESCE\(sum\(dl\.delivered_quantity\), 0\) AS quantity/.test(text)) return rows([{ quantity: String(this.lineDelivered) }]);
    if (/^SELECT issue_document_id FROM crm_schema\.delivery_plans WHERE id = \$1/.test(text)) return rows([{ issue_document_id: this.delivery.issue_document_id }]);
    if (/SELECT d\.id AS delivery_id FROM crm_schema\.delivery_plans d\s+WHERE d\.order_id = \$1 AND d\.status = 'ISSUED'/.test(text)) {
      const { status, issue_document_id, return_status } = this.delivery;
      return rows(status === 'ISSUED' && issue_document_id && return_status !== 'REQUESTED' && this.lineDelivered > 0 ? [{ delivery_id: DELIVERY }] : []);
    }
    if (/SELECT d\.id AS delivery_id, d\.issue_document_id, d\.return_document_id/.test(text)) {
      return rows(this.delivery.return_status === 'REQUESTED' ? [{ delivery_id: DELIVERY, issue_document_id: this.delivery.issue_document_id, return_document_id: this.delivery.return_document_id }] : []);
    }
    if (/SELECT d\.issue_document_id, d\.id AS delivery_id\s+FROM crm_schema\.delivery_plans d\s+WHERE d\.status = 'CANCELLED'/.test(text)) {
      return rows(this.delivery.status === 'CANCELLED' && this.delivery.issue_document_id && !this.claimed.size ? [{ delivery_id: DELIVERY, issue_document_id: this.delivery.issue_document_id }] : []);
    }
    if (/SELECT code, status FROM crm_schema\.delivery_plans WHERE id = \$1 FOR UPDATE/.test(text)) return rows([{ code: this.delivery.code, status: this.delivery.status }]);
    if (/SET status = 'PLANNED', issue_document_id = NULL/.test(text)) {
      this.delivery = { ...this.delivery, status: 'PLANNED', issue_document_id: null, issue_document_code: null };
      return rows([]);
    }
    if (/UPDATE crm_schema\.delivery_plans\s+SET status = 'ISSUED'/.test(text)) {
      this.delivery = { ...this.delivery, status: 'ISSUED' };
      return rows([]);
    }
    if (/SELECT code, status, owner_user_id FROM crm_schema\.sales_orders WHERE id = \$1/.test(text)) return rows([{ ...this.order }]);
    if (/bool_and\(delivered_quantity >= quantity\)/.test(text)) {
      return rows([{ all_delivered: this.delivered >= 10, any_delivered: this.delivered > 0, open_requests: this.delivery.status === 'REQUESTED' }]);
    }
    if (/UPDATE crm_schema\.sales_orders\s+SET status = \$2::varchar/.test(text)) {
      this.order = { ...this.order, status: String(values[1]) };
      return rows([]);
    }
    if (/UPDATE crm_schema\.sales_orders SET revision = revision \+ 1/.test(text)) {
      this.order = { ...this.order, revision: this.order.revision + 1 };
      return rows([]);
    }
    if (/INSERT INTO crm_schema\.audit_log/.test(text)) {
      this.audit.push({ action: String(values[4]), fromStatus: values[2], toStatus: values[3], reason: values[6], metadata: JSON.parse(String(values[7])) });
      return rows([{ id: `a${this.audit.length}` }]);
    }
    if (/INSERT INTO integration_schema\.outbox_events/.test(text)) {
      const event = JSON.parse(String(values[5]));
      this.outbox.push({ type: event.type, payload: event.payload });
      return rows([]);
    }
    if (/INSERT INTO crm_schema\.delivery_issue_documents/.test(text)) {
      const id = String(values[0]);
      if (this.claimed.has(id)) return rows([]);
      this.claimed.add(id);
      return rows([{ document_id: id }]);
    }
    if (/FROM crm_schema\.delivery_lines dl\s+JOIN crm_schema\.sales_order_lines l ON l\.id = dl\.order_line_id\s+WHERE dl\.delivery_id = \$1 AND l\.material_kind <> 'SERVICE'/.test(text)) {
      return rows([{ id: 'dl1', order_line_id: 'l1', material_id: MATERIAL, planned_quantity: '10', delivered_quantity: String(this.lineDelivered), serials: [] }]);
    }
    if (/UPDATE crm_schema\.delivery_lines\s+SET delivered_quantity = \$2/.test(text)) {
      this.lineDelivered = Number(values[1]);
      return rows([]);
    }
    if (/UPDATE crm_schema\.sales_order_lines\s+SET delivered_quantity = GREATEST/.test(text)) {
      this.delivered += Number(values[1]);
      return rows([]);
    }
    if (/SELECT 1 FROM crm_schema\.delivery_issue_documents WHERE document_id = \$1/.test(text)) {
      return rows(this.claimed.has(String(values[0])) ? [{ '?column?': 1 }] : []);
    }
    if (/SELECT 1 FROM crm_schema\.audit_log/.test(text)) {
      return rows(this.audit.some((entry) => entry.action === values[2] && entry.metadata['documentId'] === values[3]) ? [{ '?column?': 1 }] : []);
    }
    if (/INSERT INTO crm_schema\.integration_requests/.test(text)) {
      this.requests.push({ operation: String(values[0]), key: String(values[1]), payload: JSON.parse(String(values[2])) });
      return rows([]);
    }
    if (/SELECT (d\.)?id, (d\.)?issue_document_id\s+FROM crm_schema\.delivery_plans/.test(text)) {
      return rows(this.delivery.status === 'REQUESTED' ? [{ id: DELIVERY, issue_document_id: this.delivery.issue_document_id }] : []);
    }
    if (/UPDATE crm_schema\.delivery_plans SET status = 'CANCELLED'/.test(text)) {
      if (['PLANNED', 'REQUESTED'].includes(this.delivery.status)) this.delivery = { ...this.delivery, status: 'CANCELLED' };
      return rows([]);
    }
    if (/UPDATE crm_schema\.sales_orders\s+SET status = 'CANCELLED'/.test(text)) {
      this.order = { ...this.order, status: 'CANCELLED', revision: this.order.revision + 1 };
      return rows([]);
    }
    return rows([]);
  }

  /** Có câu lệnh nào đụng sổ công nợ hay dòng doanh số không. */
  touchedAccounting(): boolean {
    return this.statements.some((text) => /receivable_entries|receivable\.recognition|INSERT INTO crm_schema\.sales_facts|to_regclass\('crm_schema\.sales_facts'\)/.test(text));
  }

  database(): CrmDatabase {
    const client = { query: (text: string, values?: unknown[]) => this.query(text, values) };
    return {
      pool: async () => client,
      transaction: async (_tenant: string, work: (value: unknown) => Promise<unknown>) => work(client),
    } as unknown as CrmDatabase;
  }
}

const balances: OrderBalanceReader = { outstanding: async () => 'unknown' };

const issued = (extra: Record<string, unknown> = {}) => ({
  documentId: DOC,
  documentCode: 'PX001',
  sourceType: 'crm_delivery',
  sourceId: DELIVERY,
  postedAt: '2026-10-28T02:00:00.000Z',
  actorUserId: null,
  lines: [{ materialId: MATERIAL, materialCode: 'VT', quantity: 10, costAmount: 100, serials: [], direction: 'OUT' }],
  ...extra,
});

describe('Kho huỷ yêu cầu xuất (inventory.stock-document.cancelled)', () => {
  const event = { documentId: DOC, documentCode: 'PX001', sourceType: 'crm_delivery', sourceId: DELIVERY, reason: 'Hết xe', actorUserId: OWNER };

  it('đợt Đã yêu cầu xuất về Kế hoạch, bỏ mã chứng từ, đơn lùi Đã xác nhận, nhật ký và báo người phụ trách', async () => {
    const sql = new FakeSql();
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, event)).toBe('applied');
    expect(sql.delivery).toMatchObject({ status: 'PLANNED', issue_document_id: null, issue_document_code: null });
    expect(sql.order.status).toBe('CONFIRMED');
    expect(sql.audit).toEqual([
      expect.objectContaining({
        action: 'issue-cancelled',
        fromStatus: 'DELIVERING',
        toStatus: 'CONFIRMED',
        reason: 'Kho đã huỷ chứng từ xuất PX001: Hết xe',
        metadata: expect.objectContaining({ deliveryId: DELIVERY, documentId: DOC, documentCode: 'PX001', by: 'INVENTORY' }),
      }),
    ]);
    expect(sql.outbox).toEqual([
      { type: CRM_DELIVERY_ISSUE_CANCELLED, payload: expect.objectContaining({ orderId: ORDER, deliveryId: DELIVERY, recipientUserIds: [OWNER], deepLink: `/modules/crm#orders/${ORDER}` }) },
    ]);
    // Không tăng revision: người đang mở đơn không bị STALE_VERSION vì sự kiện của Kho.
    expect(sql.order.revision).toBe(7);
  });

  it('nhận trùng, chứng từ cũ, đợt đã xuất: bỏ qua, không ghi gì', async () => {
    const sql = new FakeSql();
    await applyIssueRequestCancelled(sql.database(), TENANT, event);
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, event)).toBe('ignored');
    expect(sql.audit).toHaveLength(1);

    const other = new FakeSql();
    other.delivery.issue_document_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    expect(await applyIssueRequestCancelled(other.database(), TENANT, event)).toBe('ignored');

    const done = new FakeSql();
    done.delivery.status = 'ISSUED';
    expect(await applyIssueRequestCancelled(done.database(), TENANT, event)).toBe('ignored');
    expect([...other.audit, ...done.audit, ...other.outbox, ...done.outbox]).toEqual([]);
  });

  it('Bán hàng tự rút yêu cầu (sự kiện đến trước khi service ghi): ghi là người bán rút, không báo "Kho đã huỷ"', async () => {
    const sql = new FakeSql();
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, { ...event, cancelledBySource: true, reason: null })).toBe('applied');
    expect(sql.delivery.status).toBe('PLANNED');
    expect(sql.audit[0]?.metadata).toMatchObject({ by: 'SALES' });
    expect(sql.outbox).toEqual([]);
  });

  it('chứng từ của nguồn khác hoặc thiếu id: bỏ qua không mở transaction', async () => {
    const sql = new FakeSql();
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, { ...event, sourceType: 'crm_warranty' })).toBe('ignored');
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, { ...event, documentId: 'x' })).toBe('ignored');
    expect(sql.statements).toEqual([]);
  });

  it('huỷ đến sau khi đã xuất (cùng đợt): không lùi đợt', async () => {
    const sql = new FakeSql();
    await applyStockIssued(sql.database(), TENANT, issued(), balances);
    expect(sql.delivery.status).toBe('ISSUED');
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, event)).toBe('ignored');
    expect(sql.delivery.status).toBe('ISSUED');
  });
});

describe('Kho xuất kho (inventory.stock.issued)', () => {
  it('đợt sang Đã xuất kho thì báo người phụ trách đơn (crm.delivery.issued)', async () => {
    const sql = new FakeSql();
    expect(await applyStockIssued(sql.database(), TENANT, issued(), balances)).toBe('applied');
    expect(sql.outbox.filter((entry) => entry.type === CRM_DELIVERY_ISSUED)).toEqual([
      { type: CRM_DELIVERY_ISSUED, payload: expect.objectContaining({ attention: false, documentCode: 'PX001', recipientUserIds: [OWNER], deepLink: `/modules/crm#orders/${ORDER}` }) },
    ]);
    // Nhận trùng: không áp lại, không báo lại.
    expect(await applyStockIssued(sql.database(), TENANT, issued(), balances)).toBe('ignored');
    expect(sql.outbox.filter((entry) => entry.type === CRM_DELIVERY_ISSUED)).toHaveLength(1);
  });

  it('đơn đã huỷ: ghi số đã giao cho khớp Kho nhưng không ghi công nợ, doanh số; báo cần xử lý tay', async () => {
    const sql = new FakeSql();
    sql.order.status = 'CANCELLED';
    sql.delivery.status = 'CANCELLED';
    expect(await applyStockIssued(sql.database(), TENANT, issued(), balances)).toBe('applied');
    expect(sql.touchedAccounting()).toBe(false);
    expect(sql.delivered).toBe(10);
    expect(sql.order.status).toBe('CANCELLED');
    expect(sql.audit).toEqual([
      expect.objectContaining({ action: ISSUED_UNACCOUNTED_ACTION, metadata: expect.objectContaining({ documentId: DOC }) }),
      // Hàng đã rời kho cho đơn đã huỷ: tự yêu cầu Kho lập phiếu nhập trả nháp.
      expect.objectContaining({ action: 'return-requested', metadata: expect.objectContaining({ documentId: DOC, attempt: 1 }) }),
    ]);
    expect(sql.outbox).toEqual([{ type: CRM_DELIVERY_ISSUED, payload: expect.objectContaining({ attention: true, title: 'Kho đã xuất hàng của đơn đã huỷ' }) }]);

    // Chứng từ đảo của chứng từ đó cũng không ghi bút đảo công nợ.
    sql.statements = [];
    const reversal = issued({ documentId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', documentCode: 'PX001-D', reversesDocumentId: DOC });
    expect(await applyStockIssued(sql.database(), TENANT, reversal, balances)).toBe('applied');
    expect(sql.touchedAccounting()).toBe(false);
  });

  it('đơn còn hiệu lực: ghi công nợ như cũ', async () => {
    const sql = new FakeSql();
    await applyStockIssued(sql.database(), TENANT, issued(), balances);
    expect(sql.touchedAccounting()).toBe(true);
  });
});

describe('Huỷ đơn khi đợt đã yêu cầu xuất', () => {
  it('xếp lệnh huỷ chứng từ xuất nháp ở Kho trong cùng transaction huỷ đơn', async () => {
    const sql = new FakeSql();
    const store = new PostgresSalesOrderStore(sql.database(), balances);
    await store.cancel(TENANT, ORDER, 7, 'DELIVERING', 'Khách huỷ', OWNER);
    expect(sql.requests).toEqual([
      {
        operation: ISSUE_REQUEST_CANCEL_OPERATION,
        key: `crm-issue-cancel:${DOC}`,
        payload: { documentId: DOC, deliveryId: DELIVERY, reason: 'Huỷ đơn DH2600001: Khách huỷ', actorUserId: OWNER },
      },
    ]);
    expect(sql.delivery.status).toBe('CANCELLED');
    const queued = sql.statements.findIndex((text) => /INSERT INTO crm_schema\.integration_requests/.test(text));
    const cancelled = sql.statements.findIndex((text) => /SET status = 'CANCELLED', cancelled_at/.test(text));
    expect(queued).toBeGreaterThan(cancelled);
  });

  it('gửi lệnh huỷ: Kho đã ghi sổ hoặc không còn chứng từ thì lệnh xong; lỗi khác để thử lại', async () => {
    const claimedRow = { id: 'q1', operation: ISSUE_REQUEST_CANCEL_OPERATION, payload: { documentId: DOC, deliveryId: DELIVERY, reason: 'Huỷ đơn', actorUserId: null } };
    const run = async (failure?: Error) => {
      const { updates, sql, database } = dispatcherDatabase(claimedRow);
      sql.order.status = 'CANCELLED';
      sql.delivery.status = 'CANCELLED';
      const inventory = {
        cancelIssueRequest: failure ? jest.fn().mockRejectedValue(failure) : jest.fn().mockResolvedValue({ documentId: DOC, documentCode: 'PX001', status: 'CANCELLED' }),
      } as unknown as InventoryClient;
      await new PostgresIntegrationRequests(database, inventory).dispatch(TENANT);
      return { updates, inventory, sql };
    };
    const ok = await run();
    expect(ok.inventory.cancelIssueRequest).toHaveBeenCalledWith(TENANT, { documentId: DOC, sourceId: DELIVERY, reason: 'Huỷ đơn', actorUserId: null });
    expect(ok.updates).toContainEqual({ text: expect.stringMatching(/SET status = 'SUCCEEDED'/), values: ['q1', JSON.stringify({ status: 'CANCELLED' })] });
    expect(ok.sql.requests).toEqual([]);
    // Kho đã ghi sổ trước khi lệnh huỷ tới: lệnh xong và xếp lệnh yêu cầu Kho lập phiếu nhập trả nháp.
    const posted = await run(new CrmError('ISSUE_REQUEST_POSTED', 'Đã ghi sổ.', 409));
    expect(posted.updates).toContainEqual({ text: expect.stringMatching(/SET status = 'SUCCEEDED'/), values: ['q1', JSON.stringify({ status: 'POSTED' })] });
    expect(posted.sql.requests).toEqual([
      {
        operation: DELIVERY_RETURN_OPERATION,
        key: `crm-delivery-return:${DELIVERY}`,
        payload: { deliveryId: DELIVERY, documentId: DOC, attempt: 1, idempotencyKey: `crm-delivery-return:${DELIVERY}`, reason: 'Huỷ đơn', actorUserId: null },
      },
    ]);
    expect(posted.sql.delivery.return_status).toBe('REQUESTED');
    const down = await run(new CrmError('INVENTORY_UNAVAILABLE', 'Kho lỗi.', 503));
    expect(down.updates.some((entry) => /SET status = 'FAILED'/.test(entry.text))).toBe(true);
  });
});

/** Pool giả cho dispatcher: lệnh được giành là `claimedRow`; transaction chạy trên `FakeSql`. */
function dispatcherDatabase(claimedRow: Record<string, unknown>) {
  const updates: { text: string; values: unknown[] }[] = [];
  const sql = new FakeSql();
  const pool = {
    query: async (text: string, values: unknown[] = []) => {
      if (/UPDATE crm_schema\.integration_requests r/.test(text)) return { rows: [claimedRow] };
      updates.push({ text, values });
      return { rows: [] };
    },
  };
  const client = { query: (text: string, values?: unknown[]) => sql.query(text, values) };
  const database = {
    pool: async () => pool,
    transaction: async (_tenant: string, work: (value: unknown) => Promise<unknown>) => work(client),
  } as unknown as CrmDatabase;
  return { updates, sql, database };
}

const returned = (extra: Record<string, unknown> = {}) => ({
  documentId: RETURN_DOC,
  documentCode: 'PN001',
  docType: 'RECEIPT_SALES_RETURN',
  sourceType: 'crm_delivery',
  sourceId: DELIVERY,
  reversesDocumentId: null,
  returnsDocumentId: DOC,
  postedAt: '2026-11-02T02:00:00.000Z',
  actorUserId: OWNER,
  lines: [{ materialId: MATERIAL, materialCode: 'VT', quantity: 10, costAmount: 100, serials: [], direction: 'IN' }],
  ...extra,
});

/** Đợt đã xuất đủ 10 (có công nợ), rồi đơn bị huỷ và đã yêu cầu Kho nhập trả phiếu `RETURN_DOC`. */
async function issuedThenCancelled(): Promise<FakeSql> {
  const sql = new FakeSql();
  await applyStockIssued(sql.database(), TENANT, issued(), balances);
  sql.order.status = 'CANCELLED';
  sql.delivery = { ...sql.delivery, return_status: 'REQUESTED', return_document_id: RETURN_DOC, return_document_code: 'PN001' };
  sql.audit = [];
  sql.outbox = [];
  sql.statements = [];
  return sql;
}

describe('Huỷ đơn đã xuất kho: nhập trả', () => {
  it('huỷ đơn có đợt Đã xuất kho: xếp lệnh yêu cầu Kho lập phiếu nhập trả nháp, đợt Chờ nhập trả, đợt giữ Đã xuất kho', async () => {
    const sql = new FakeSql();
    sql.order.status = 'DELIVERED';
    sql.delivery.status = 'ISSUED';
    sql.lineDelivered = 10;
    const store = new PostgresSalesOrderStore(sql.database(), balances);
    await store.cancel(TENANT, ORDER, 7, 'DELIVERED', 'Khách trả hàng', OWNER);
    expect(sql.requests).toEqual([
      {
        operation: DELIVERY_RETURN_OPERATION,
        key: `crm-delivery-return:${DELIVERY}`,
        payload: expect.objectContaining({ deliveryId: DELIVERY, documentId: DOC, attempt: 1, reason: 'Huỷ đơn DH2600001: Khách trả hàng', actorUserId: OWNER }),
      },
    ]);
    expect(sql.delivery).toMatchObject({ status: 'ISSUED', return_status: 'REQUESTED' });
    expect(sql.audit.map((entry) => entry.action)).toEqual(['return-requested', 'cancel']);
    expect(sql.audit[1].metadata).toMatchObject({ returnDeliveries: [DELIVERY] });
  });

  it('gửi lệnh nhập trả: ghi mã phiếu, báo người phụ trách một lần; Kho báo hết hàng để trả thì bỏ chờ; lỗi hạ tầng để thử lại', async () => {
    const payload = { deliveryId: DELIVERY, documentId: DOC, attempt: 1, idempotencyKey: `crm-delivery-return:${DELIVERY}`, reason: 'Huỷ đơn', actorUserId: OWNER };
    const claimedRow = { id: 'q2', operation: DELIVERY_RETURN_OPERATION, payload };
    const run = async (outcome: { documentId: string; documentCode: string; status: string } | Error) => {
      const { updates, sql, database } = dispatcherDatabase(claimedRow);
      sql.order.status = 'CANCELLED';
      sql.delivery = { ...sql.delivery, status: 'ISSUED', return_status: 'REQUESTED' };
      sql.lineDelivered = 10;
      const inventory = {
        createIssueReturn: outcome instanceof Error ? jest.fn().mockRejectedValue(outcome) : jest.fn().mockResolvedValue(outcome),
      } as unknown as InventoryClient;
      await new PostgresIntegrationRequests(database, inventory).dispatch(TENANT);
      return { updates, sql, inventory };
    };
    const ok = await run({ documentId: RETURN_DOC, documentCode: 'PN001', status: 'DRAFT' });
    expect(ok.inventory.createIssueReturn).toHaveBeenCalledWith(TENANT, {
      documentId: DOC,
      sourceId: DELIVERY,
      idempotencyKey: `crm-delivery-return:${DELIVERY}`,
      reason: 'Huỷ đơn',
      actorUserId: OWNER,
    });
    expect(ok.sql.delivery).toMatchObject({ return_status: 'REQUESTED', return_document_id: RETURN_DOC, return_document_code: 'PN001' });
    expect(ok.sql.outbox).toEqual([
      { type: CRM_DELIVERY_RETURN_REQUESTED, payload: expect.objectContaining({ returnDocumentId: RETURN_DOC, quantity: 10, recipientUserIds: [OWNER], deepLink: `/modules/crm#orders/${ORDER}` }) },
      // Báo thủ kho (người nhận theo quyền ghi phiếu Kho ở catalog), link sang màn Kho.
      {
        type: CRM_DELIVERY_RETURN_PENDING_WAREHOUSE,
        payload: expect.objectContaining({ returnDocumentId: RETURN_DOC, recipientUserIds: [], deepLink: '/modules/inventory#issue-requests' }),
      },
    ]);
    expect(ok.updates.some((entry) => /SET status = 'SUCCEEDED'/.test(entry.text))).toBe(true);

    for (const code of ['NOTHING_TO_RETURN', 'STOCK_DOCUMENT_ALREADY_REVERSED']) {
      const settled = await run(new CrmError(code, 'Kho đã trả hết.', 409));
      expect(settled.sql.delivery).toMatchObject({ return_status: null, return_attempt: 2 });
      expect(settled.sql.audit.map((entry) => entry.action)).toEqual(['return-settled']);
      expect(settled.updates.some((entry) => /SET status = 'SUCCEEDED'/.test(entry.text))).toBe(true);
    }
    const down = await run(new CrmError('INVENTORY_UNAVAILABLE', 'Kho lỗi.', 503));
    expect(down.sql.delivery.return_status).toBe('REQUESTED');
    expect(down.updates.some((entry) => /SET status = 'FAILED'/.test(entry.text))).toBe(true);
  });

  it('Kho xuất cho đơn đã huỷ: không ghi công nợ, tự yêu cầu nhập trả, thông báo đã tạo phiếu nhập trả nháp', async () => {
    const sql = new FakeSql();
    sql.order.status = 'CANCELLED';
    sql.delivery.status = 'CANCELLED';
    expect(await applyStockIssued(sql.database(), TENANT, issued(), balances)).toBe('applied');
    expect(sql.touchedAccounting()).toBe(false);
    expect(sql.requests).toEqual([expect.objectContaining({ operation: DELIVERY_RETURN_OPERATION, key: `crm-delivery-return:${DELIVERY}` })]);
    expect(sql.delivery).toMatchObject({ status: 'ISSUED', return_status: 'REQUESTED' });
    const notice = sql.outbox.find((entry) => entry.type === CRM_DELIVERY_ISSUED);
    expect(String(notice?.payload['summary'])).toContain('đã tạo phiếu nhập trả nháp');
  });

  it('Kho ghi sổ nhập trả đủ: trừ số đã giao, bút đảo công nợ, đợt Đã nhập trả, đơn vẫn Đã huỷ, báo người phụ trách; nhận trùng bỏ qua', async () => {
    const sql = await issuedThenCancelled();
    expect(await applyStockReturned(sql.database(), TENANT, returned(), balances)).toBe('applied');
    expect(sql.lineDelivered).toBe(0);
    expect(sql.delivered).toBe(0);
    expect(sql.delivery).toMatchObject({ status: 'REVERSED', return_status: 'POSTED', return_document_id: RETURN_DOC });
    expect(sql.order.status).toBe('CANCELLED');
    expect(sql.touchedAccounting()).toBe(true);
    // Bút đảo công nợ theo nguồn là phiếu nhập trả, đảo vào khoản nợ của chứng từ xuất gốc.
    expect(sql.statements.some((text) => /SELECT 1 FROM crm_schema\.delivery_issue_documents WHERE document_id = \$1 AND delivery_id = \$2/.test(text))).toBe(true);
    expect(sql.audit.map((entry) => entry.action)).toEqual(['delivery-returned']);
    expect(sql.outbox).toEqual([{ type: CRM_DELIVERY_RETURNED, payload: expect.objectContaining({ returnDocumentId: RETURN_DOC, quantity: 10, recipientUserIds: [OWNER] }) }]);
    expect(await applyStockReturned(sql.database(), TENANT, returned(), balances)).toBe('ignored');
    expect(sql.outbox).toHaveLength(1);
  });

  it('nhập trả một phần: đợt còn Đã xuất kho với phần còn lại, nhập trả Đã ghi sổ', async () => {
    const sql = await issuedThenCancelled();
    const partial = returned({ lines: [{ materialId: MATERIAL, materialCode: 'VT', quantity: 4, costAmount: 40, serials: [], direction: 'IN' }] });
    expect(await applyStockReturned(sql.database(), TENANT, partial, balances)).toBe('applied');
    expect(sql.lineDelivered).toBe(6);
    expect(sql.delivery).toMatchObject({ status: 'ISSUED', return_status: 'POSTED' });
    expect(String(sql.outbox[0]?.payload['summary'])).toContain('một phần');
  });

  it('phiếu nhập trả đến trước chứng từ xuất gốc: lỗi tạm để thử lại, không ghi gì', async () => {
    const sql = new FakeSql();
    sql.order.status = 'CANCELLED';
    await expect(applyStockReturned(sql.database(), TENANT, returned(), balances)).rejects.toBeInstanceOf(ReversalBeforeOriginalError);
    expect(sql.claimed.size).toBe(0);
    // Không có returnsDocumentId (Kho cũ): lấy chứng từ xuất của đợt.
    const old = await issuedThenCancelled();
    expect(await applyStockReturned(old.database(), TENANT, returned({ returnsDocumentId: undefined }), balances)).toBe('applied');
    expect(old.delivery.status).toBe('REVERSED');
  });

  it('chứng từ xuất gốc không ghi công nợ (Kho xuất cho đơn đã huỷ): nhập trả không ghi bút đảo, vẫn trừ số đã giao', async () => {
    const sql = new FakeSql();
    sql.order.status = 'CANCELLED';
    sql.delivery.status = 'CANCELLED';
    await applyStockIssued(sql.database(), TENANT, issued(), balances);
    sql.statements = [];
    expect(await applyStockReturned(sql.database(), TENANT, returned(), balances)).toBe('applied');
    expect(sql.touchedAccounting()).toBe(false);
    expect(sql.lineDelivered).toBe(0);
    expect(sql.delivery).toMatchObject({ status: 'REVERSED', return_status: 'POSTED' });
  });

  it('thủ kho huỷ phiếu nhập trả đang chờ: đợt Kho huỷ phiếu nhập trả, số đã giao giữ nguyên, báo người phụ trách; phiếu khác bỏ qua', async () => {
    const sql = await issuedThenCancelled();
    const cancel = { documentId: RETURN_DOC, documentCode: 'PN001', docType: 'RECEIPT_SALES_RETURN', sourceType: 'crm_delivery', sourceId: DELIVERY, reason: 'Khách giữ hàng', actorUserId: OWNER };
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, { ...cancel, documentId: 'ffffffff-1111-4fff-8fff-ffffffffffff' })).toBe('ignored');
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, cancel)).toBe('applied');
    expect(sql.delivery).toMatchObject({ status: 'ISSUED', return_status: 'CANCELLED' });
    expect(sql.lineDelivered).toBe(10);
    expect(sql.audit.map((entry) => entry.action)).toEqual(['return-cancelled']);
    expect(sql.outbox).toEqual([{ type: CRM_DELIVERY_RETURN_CANCELLED, payload: expect.objectContaining({ returnDocumentId: RETURN_DOC, recipientUserIds: [OWNER] }) }]);
    expect(await applyIssueRequestCancelled(sql.database(), TENANT, cancel)).toBe('ignored');

    // Yêu cầu nhập trả lại sau khi Kho huỷ phiếu: lần yêu cầu mới, khoá mới.
    const store = new PostgresSalesOrderStore(sql.database(), balances);
    await store.requestDeliveryReturn(TENANT, ORDER, sql.order.revision, DELIVERY, { reason: null, actorId: OWNER });
    expect(sql.requests.at(-1)).toMatchObject({ operation: DELIVERY_RETURN_OPERATION, key: `crm-delivery-return:${DELIVERY}:2` });
    expect(sql.delivery).toMatchObject({ return_status: 'REQUESTED', return_attempt: 2, return_document_id: null });
    await expect(store.requestDeliveryReturn(TENANT, ORDER, sql.order.revision, DELIVERY, { reason: null, actorId: OWNER })).rejects.toMatchObject({
      code: 'RETURN_NOT_REQUESTABLE',
    });
  });
});

describe('Đối soát yêu cầu xuất chờ lâu', () => {
  const status = (extra: Partial<IssueRequestStatus> = {}): IssueRequestStatus => ({
    documentId: DOC,
    documentCode: 'PX001',
    status: 'POSTED',
    sourceId: DELIVERY,
    reversesDocumentId: null,
    postedAt: '2026-10-28T02:00:00.000Z',
    actorUserId: OWNER,
    lines: [{ materialId: MATERIAL, materialCode: 'VT', quantity: 10, costAmount: 100, serials: ['S1'], direction: 'OUT', reservationId: null }],
    ...extra,
  });

  it('chứng từ đã ghi sổ: áp như sự kiện xuất kho rồi tới chứng từ đảo; đã huỷ: đợt về Kế hoạch; còn nháp: để nguyên', async () => {
    const appliers = { issued: jest.fn().mockResolvedValue('applied'), cancelled: jest.fn().mockResolvedValue('applied') };
    const reversal = status({ documentId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', reversesDocumentId: DOC, postedAt: '2026-10-29T00:00:00.000Z' });
    const posted = new FakeSql();
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([reversal, status()]) };
    const result = await reconcileIssueRequests(posted.database(), inventory, TENANT, balances, { appliers });
    expect(inventory.issueRequestStatuses).toHaveBeenCalledWith(TENANT, [DELIVERY]);
    expect(result).toEqual({ checked: 1, issued: 1, cancelled: 0, missing: 0, returned: 0, returnCancelled: 0 });
    expect(appliers.issued.mock.calls.map((call) => call[2].documentId)).toEqual([DOC, reversal.documentId]);
    expect(appliers.issued.mock.calls[0][2]).toEqual(issuedPayload(status(), DELIVERY));

    const cancelled = { issueRequestStatuses: jest.fn().mockResolvedValue([status({ status: 'CANCELLED', postedAt: null, lines: [] })]) };
    expect(await reconcileIssueRequests(new FakeSql().database(), cancelled, TENANT, balances, { appliers })).toMatchObject({ cancelled: 1 });
    expect(appliers.cancelled).toHaveBeenCalledWith(expect.anything(), TENANT, expect.objectContaining({ documentId: DOC, sourceId: DELIVERY, actorUserId: null }));

    appliers.issued.mockClear();
    const draft = { issueRequestStatuses: jest.fn().mockResolvedValue([status({ status: 'DRAFT' })]) };
    expect(await reconcileIssueRequests(new FakeSql().database(), draft, TENANT, balances, { appliers })).toEqual({
      checked: 1,
      issued: 0,
      cancelled: 0,
      missing: 0,
      returned: 0,
      returnCancelled: 0,
    });
    expect(appliers.issued).not.toHaveBeenCalled();
  });

  it('chạy thật qua handler: áp một lần, chạy lại không áp lại (idempotent)', async () => {
    const sql = new FakeSql();
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([status()]) };
    expect(await reconcileIssueRequests(sql.database(), inventory, TENANT, balances)).toMatchObject({ issued: 1 });
    expect(sql.delivery.status).toBe('ISSUED');
    // Đợt không còn Đã yêu cầu xuất: lượt sau không hỏi Kho nữa.
    expect(await reconcileIssueRequests(sql.database(), inventory, TENANT, balances)).toMatchObject({ checked: 0 });
    expect(inventory.issueRequestStatuses).toHaveBeenCalledTimes(1);
  });

  it('không thấy chứng từ ở Kho: chỉ đếm, không sửa; không có đợt nào thì không gọi Kho', async () => {
    const appliers = { issued: jest.fn(), cancelled: jest.fn() };
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([]) };
    expect(await reconcileIssueRequests(new FakeSql().database(), inventory, TENANT, balances, { appliers })).toMatchObject({ missing: 1 });
    expect(appliers.issued).not.toHaveBeenCalled();
    const idle = new FakeSql();
    idle.delivery.status = 'PLANNED';
    const none = { issueRequestStatuses: jest.fn() };
    expect(await reconcileIssueRequests(idle.database(), none, TENANT, balances)).toMatchObject({ checked: 0 });
    expect(none.issueRequestStatuses).not.toHaveBeenCalled();
  });

  it('đợt chờ nhập trả lâu: phiếu đã ghi sổ thì áp như nhập trả; Kho đã huỷ đúng phiếu thì áp huỷ phiếu', async () => {
    const appliers = {
      issued: jest.fn().mockResolvedValue('applied'),
      cancelled: jest.fn(),
      returned: jest.fn().mockResolvedValue('applied'),
      returnCancelled: jest.fn().mockResolvedValue('applied'),
    };
    const sql = new FakeSql();
    sql.delivery = { ...sql.delivery, status: 'ISSUED', return_status: 'REQUESTED', return_document_id: RETURN_DOC };
    const returnDoc = status({
      documentId: RETURN_DOC,
      documentCode: 'PN001',
      docType: 'RECEIPT_SALES_RETURN',
      returnsDocumentId: DOC,
      lines: [{ materialId: MATERIAL, materialCode: 'VT', quantity: 10, costAmount: 100, serials: [], direction: 'IN', reservationId: null }],
    });
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([status(), returnDoc]) };
    expect(await reconcileIssueRequests(sql.database(), inventory, TENANT, balances, { appliers })).toMatchObject({ checked: 1, returned: 1 });
    expect(appliers.returned.mock.calls[0][2]).toEqual(returnedPayload(returnDoc, DELIVERY));
    expect(appliers.returned.mock.calls[0][2]).toMatchObject({ docType: 'RECEIPT_SALES_RETURN', returnsDocumentId: DOC });

    const cancelled = { issueRequestStatuses: jest.fn().mockResolvedValue([{ ...returnDoc, status: 'CANCELLED', lines: [] }]) };
    expect(await reconcileIssueRequests(sql.database(), cancelled, TENANT, balances, { appliers })).toMatchObject({ returnCancelled: 1 });
    expect(appliers.returnCancelled).toHaveBeenCalledWith(expect.anything(), TENANT, expect.objectContaining({ documentId: RETURN_DOC, docType: 'RECEIPT_SALES_RETURN' }));
  });

  it('đợt đã huỷ theo đơn còn chứng từ xuất chưa áp: Kho đã ghi sổ thì áp như xuất cho đợt đã huỷ (tự yêu cầu nhập trả)', async () => {
    const sql = new FakeSql();
    sql.order.status = 'CANCELLED';
    sql.delivery.status = 'CANCELLED';
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([status()]) };
    expect(await reconcileIssueRequests(sql.database(), inventory, TENANT, balances)).toMatchObject({ checked: 1, issued: 1 });
    expect(sql.touchedAccounting()).toBe(false);
    expect(sql.requests).toEqual([expect.objectContaining({ operation: DELIVERY_RETURN_OPERATION })]);
    // Đã áp: lượt sau không hỏi lại đợt này.
    inventory.issueRequestStatuses.mockClear();
    sql.delivery.return_status = 'POSTED';
    expect(await reconcileIssueRequests(sql.database(), inventory, TENANT, balances)).toMatchObject({ checked: 0 });
    expect(inventory.issueRequestStatuses).not.toHaveBeenCalled();
  });
});

describe('Đối soát đợt đã xuất (ISSUED) lỡ chứng từ đảo', () => {
  const posted = (documentId: string, extra: Partial<IssueRequestStatus> = {}): IssueRequestStatus => ({
    documentId,
    documentCode: documentId.slice(0, 4),
    status: 'POSTED',
    sourceId: DELIVERY,
    reversesDocumentId: null,
    postedAt: '2026-11-01T02:00:00.000Z',
    actorUserId: OWNER,
    lines: [{ materialId: MATERIAL, materialCode: 'VT', quantity: 10, costAmount: 100, serials: [], direction: 'OUT', reservationId: null }],
    ...extra,
  });

  it('áp lại chứng từ đảo Kho đã ghi sổ mà Bán hàng chưa áp, bỏ qua chứng từ đã áp', async () => {
    const reversalId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const sql = new FakeSql();
    sql.delivery.status = 'ISSUED';
    const base = sql.query.bind(sql);
    sql.query = async (text: string, values: unknown[] = []) => {
      if (/WHERE d\.status = 'ISSUED' AND d\.issued_at >/.test(text)) return { rows: [{ id: DELIVERY }], rowCount: 1 };
      if (/FROM crm_schema\.delivery_issue_documents WHERE delivery_id = ANY/.test(text)) return { rows: [{ delivery_id: DELIVERY, document_id: DOC }], rowCount: 1 };
      return base(text, values);
    };
    const appliers = { issued: jest.fn().mockResolvedValue('applied'), cancelled: jest.fn() };
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([posted(reversalId, { reversesDocumentId: DOC }), posted(DOC)]) };
    const result = await reconcileIssueRequests(sql.database(), inventory, TENANT, balances, { appliers });
    expect(result).toMatchObject({ lateApplied: 1, checked: 0 });
    expect(appliers.issued).toHaveBeenCalledTimes(1);
    expect(appliers.issued.mock.calls[0][2]).toMatchObject({ documentId: reversalId, reversesDocumentId: DOC });
  });

  it('đã khớp Kho thì không áp gì', async () => {
    const sql = new FakeSql();
    sql.delivery.status = 'ISSUED';
    const base = sql.query.bind(sql);
    sql.query = async (text: string, values: unknown[] = []) => {
      if (/WHERE d\.status = 'ISSUED' AND d\.issued_at >/.test(text)) return { rows: [{ id: DELIVERY }], rowCount: 1 };
      if (/FROM crm_schema\.delivery_issue_documents WHERE delivery_id = ANY/.test(text)) return { rows: [{ delivery_id: DELIVERY, document_id: DOC }], rowCount: 1 };
      return base(text, values);
    };
    const appliers = { issued: jest.fn(), cancelled: jest.fn() };
    const inventory = { issueRequestStatuses: jest.fn().mockResolvedValue([posted(DOC)]) };
    const result = await reconcileIssueRequests(sql.database(), inventory, TENANT, balances, { appliers });
    expect(result.lateApplied).toBeUndefined();
    expect(appliers.issued).not.toHaveBeenCalled();
  });
});
