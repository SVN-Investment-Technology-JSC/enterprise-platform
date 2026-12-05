import type { FinanceClient } from '../application/receivable-store.port.js';
import type { InventoryClient } from '../application/fulfillment.port.js';
import { CrmError } from '../domain/crm.error.js';
import { writeAdjustmentEvent } from './adjustment-events.js';
import type { CrmSqlClient } from './audit-log.js';
import type { CrmDatabase } from './crm.database.js';
import { PostgresIntegrationRequests, RECEIPT_VOUCHER_OPERATION } from './integration-requests.js';

/** Sự kiện thông báo của công nợ ghi cùng transaction: Tài chính từ chối tạo phiếu, điều chỉnh công nợ lập/duyệt/huỷ. */

const TENANT = '10000000-0000-4000-8000-000000000001';
const RECEIPT = '20000000-0000-4000-8000-000000000002';
const CUSTOMER = '30000000-0000-4000-8000-000000000003';
const COLLECTOR = '50000000-0000-4000-8000-000000000005';
const OWNER = '60000000-0000-4000-8000-000000000006';
const MANAGER = '70000000-0000-4000-8000-000000000007';
const ADJUSTMENT = '80000000-0000-4000-8000-000000000008';

interface Call {
  readonly sql: string;
  readonly values: readonly unknown[];
  readonly inTransaction: boolean;
}

const outboxOf = (calls: readonly Call[]) =>
  calls.filter((call) => call.sql.includes('integration_schema.outbox_events')).map((call) => JSON.parse(String(call.values[5])) as Record<string, unknown>);

describe('Tài chính từ chối tạo phiếu thu (crm.receipt.voucher-failed)', () => {
  function setup(options: { alreadyRecorded?: boolean } = {}) {
    const calls: Call[] = [];
    const respond = (inTransaction: boolean) =>
      jest.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values, inTransaction });
        if (sql.includes("SET status = 'PROCESSING'"))
          return {
            rows: [
              {
                id: 'request-1',
                operation: RECEIPT_VOUCHER_OPERATION,
                payload: { receiptId: RECEIPT, request: { idempotencyKey: `crm-receipt:${RECEIPT}`, sourceRef: RECEIPT } },
              },
            ],
          };
        if (sql.includes('UPDATE crm_schema.receipts SET voucher_error'))
          return { rows: options.alreadyRecorded ? [] : [{ id: RECEIPT, code: 'TT-0001', customer_id: CUSTOMER, amount: '5000000', created_by: COLLECTOR }] };
        if (sql.includes('FROM crm_schema.customers WHERE id = $1')) return { rows: [{ code: 'KH01', name: 'Công ty A', owner_user_id: OWNER }] };
        return { rows: [] };
      });
    const pool = { query: respond(false) };
    const client = { query: respond(true) };
    let transactions = 0;
    const database = {
      pool: async () => pool,
      transaction: async <T>(_tenantId: string, work: (c: typeof client) => Promise<T>) => {
        transactions += 1;
        return work(client);
      },
    } as unknown as CrmDatabase;
    const finance = {
      createReceiptVoucher: jest.fn(async () => {
        throw new CrmError('FINANCE_VALIDATION', 'Ngày chứng từ không hợp lệ.', 422);
      }),
    } as unknown as FinanceClient;
    const requests = new PostgresIntegrationRequests(database, {} as InventoryClient, finance);
    return { requests, calls, transactions: () => transactions };
  }

  it('ghi lỗi lên lần thu, đánh dấu lệnh thất bại và báo người thu, người phụ trách trong cùng một transaction', async () => {
    const { requests, calls, transactions } = setup();
    await requests.dispatch(TENANT);
    expect(transactions()).toBe(1);
    const inTx = calls.filter((call) => call.inTransaction).map((call) => call.sql);
    expect(inTx.some((sql) => sql.includes('UPDATE crm_schema.integration_requests'))).toBe(true);
    expect(inTx.some((sql) => sql.includes('UPDATE crm_schema.receipts SET voucher_error'))).toBe(true);
    const events = outboxOf(calls);
    expect(events).toHaveLength(1);
    expect(calls.find((call) => call.sql.includes('outbox_events'))?.inTransaction).toBe(true);
    expect(events[0]).toMatchObject({
      type: 'crm.receipt.voucher-failed',
      payload: {
        receiptId: RECEIPT,
        reason: 'Ngày chứng từ không hợp lệ.',
        actorUserId: null,
        recipientUserIds: [COLLECTOR, OWNER],
        deepLink: `/modules/crm#receivables/${CUSTOMER}?receipt=${RECEIPT}`,
      },
    });
    expect(String((events[0].payload as Record<string, unknown>).summary)).toContain('Tài chính không tạo được phiếu thu cho lần thu TT-0001');
  });

  it('lỗi đã ghi y hệt (hoặc lần thu đã gửi lại bằng khoá khác): không báo lại', async () => {
    const { requests, calls } = setup({ alreadyRecorded: true });
    await requests.dispatch(TENANT);
    expect(outboxOf(calls)).toHaveLength(0);
  });
});

describe('điều chỉnh công nợ', () => {
  function client(created_by = COLLECTOR): CrmSqlClient & { calls: Call[] } {
    const calls: Call[] = [];
    const fake = {
      calls,
      query: jest.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values, inTransaction: true });
        if (sql.includes('FROM crm_schema.receivable_adjustments d JOIN crm_schema.customers c'))
          return {
            rows: [
              {
                id: ADJUSTMENT,
                code: 'DC-0001',
                customer_id: CUSTOMER,
                direction: 'DECREASE',
                amount: '100000',
                reason: 'Chiết khấu thanh toán',
                created_by,
                customer_code: 'KH01',
                customer_name: 'Công ty A',
                owner_user_id: OWNER,
              },
            ],
          };
        return { rows: [] };
      }),
    };
    return fake as unknown as CrmSqlClient & { calls: Call[] };
  }

  it('chờ duyệt: báo theo quyền duyệt (quản lý bán hàng), người lập là người thao tác; mở Việc cần xử lý, chỉ sẵn đúng điều chỉnh', async () => {
    const fake = client();
    await writeAdjustmentEvent(fake, TENANT, 'crm.receivable-adjustment.approval-requested', ADJUSTMENT, { actorUserId: COLLECTOR, actorName: 'An' });
    const [event] = outboxOf(fake.calls);
    expect(event).toMatchObject({
      type: 'crm.receivable-adjustment.approval-requested',
      payload: { adjustmentId: ADJUSTMENT, approvalPermissions: ['crm.manage', 'crm.read.all'], actorUserId: COLLECTOR, deepLink: `/modules/crm#tasks/${ADJUSTMENT}` },
    });
    expect((event.payload as Record<string, unknown>).recipientUserIds).toBeUndefined();
    expect(String((event.payload as Record<string, unknown>).summary)).toBe(
      'An đề nghị giảm trừ công nợ 100.000 đ (DC-0001) cho khách KH01 - Công ty A. Lý do: Chiết khấu thanh toán',
    );
  });

  it('đã duyệt: báo người lập và người phụ trách khách, trừ người duyệt', async () => {
    const fake = client();
    await writeAdjustmentEvent(fake, TENANT, 'crm.receivable-adjustment.approved', ADJUSTMENT, { actorUserId: OWNER, actorName: 'Quản lý Bình' });
    const [event] = outboxOf(fake.calls);
    expect(event).toMatchObject({ type: 'crm.receivable-adjustment.approved', payload: { recipientUserIds: [COLLECTOR], actorUserId: OWNER } });
    expect(String((event.payload as Record<string, unknown>).summary)).toContain('Quản lý Bình đã duyệt giảm trừ công nợ 100.000 đ');
  });

  it('đã huỷ: kèm lý do huỷ, báo cả hai khi người khác huỷ', async () => {
    const fake = client();
    await writeAdjustmentEvent(fake, TENANT, 'crm.receivable-adjustment.cancelled', ADJUSTMENT, {
      actorUserId: MANAGER,
      actorName: 'Quản lý Bình',
      cancelReason: 'Nhập nhầm khách',
    });
    const [event] = outboxOf(fake.calls);
    expect(event).toMatchObject({
      type: 'crm.receivable-adjustment.cancelled',
      payload: { recipientUserIds: [COLLECTOR, OWNER], cancelReason: 'Nhập nhầm khách', deepLink: `/modules/crm#receivables/${CUSTOMER}` },
    });
    expect(String((event.payload as Record<string, unknown>).summary)).toContain('Lý do huỷ: Nhập nhầm khách');
  });
});
