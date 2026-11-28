import type { CrmDatabase } from './crm.database.js';
import { applyFinanceVoucherEvent } from './finance-events.js';

/**
 * Bán hàng áp kết quả phiếu thu Tài chính vào lần thu và báo người thu, người phụ trách khách bằng đúng một sự kiện outbox
 * mỗi lần đổi trạng thái (cùng transaction); nhận trùng sự kiện không báo lại.
 */

const TENANT = '10000000-0000-4000-8000-000000000001';
const RECEIPT = '20000000-0000-4000-8000-000000000002';
const CUSTOMER = '30000000-0000-4000-8000-000000000003';
const VOUCHER = '40000000-0000-4000-8000-000000000004';
const COLLECTOR = '50000000-0000-4000-8000-000000000005';
const OWNER = '60000000-0000-4000-8000-000000000006';
const ACCOUNTANT = '70000000-0000-4000-8000-000000000007';

interface Call {
  readonly sql: string;
  readonly values: readonly unknown[];
}

function fakeDatabase(receipt: Record<string, unknown>) {
  const calls: Call[] = [];
  let transactions = 0;
  const client = {
    query: jest.fn(async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes("to_regclass('crm_schema.receivable_entries')")) return { rows: [{ ready: true }] };
      if (sql.includes('FROM crm_schema.receipts WHERE id = $1 FOR UPDATE')) return { rows: [receipt] };
      if (sql.includes('INSERT INTO crm_schema.audit_log')) return { rows: [{ id: 'audit-1' }] };
      if (sql.includes('FROM crm_schema.customers WHERE id = $1')) return { rows: [{ code: 'KH01', name: 'Công ty A', owner_user_id: OWNER }] };
      if (sql.includes('INSERT INTO crm_schema.receivable_entries')) return { rows: [{ id: 'entry-1' }] };
      return { rows: [] };
    }),
  };
  const database = {
    transaction: async <T>(_tenantId: string, work: (c: typeof client) => Promise<T>) => {
      transactions += 1;
      return work(client);
    },
  } as unknown as CrmDatabase;
  const outbox = () =>
    calls.filter((call) => call.sql.includes('integration_schema.outbox_events')).map((call) => JSON.parse(String(call.values[5])) as Record<string, unknown>);
  return { database, calls, outbox, transactions: () => transactions };
}

const receipt = (status: string, over: Record<string, unknown> = {}) => ({
  id: RECEIPT,
  code: 'TT-0001',
  customer_id: CUSTOMER,
  amount: '5000000',
  status,
  receipt_date: '2026-11-20',
  finance_voucher_id: VOUCHER,
  finance_voucher_code: 'NHAP_PT_2611_0001',
  created_by: COLLECTOR,
  ...over,
});

const source = { sourceModule: 'crm', sourceRef: RECEIPT, voucherId: VOUCHER };

describe('kết quả phiếu thu Tài chính báo người thu bên Bán hàng', () => {
  it('trả lại: một sự kiện crm.receipt.returned (ưu tiên cần xử lý), người thu và người phụ trách, kèm lý do, mở thẳng lần thu', async () => {
    const fake = fakeDatabase(receipt('VOUCHER_DRAFT'));
    const outcome = await applyFinanceVoucherEvent(fake.database, TENANT, 'finance.voucher.returned', {
      ...source,
      reason: 'Sai số tài khoản',
      actorId: ACCOUNTANT,
      actorName: 'Kế toán Lan',
    });
    expect(outcome).toBe('applied');
    const events = fake.outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'crm.receipt.returned',
      tenantId: TENANT,
      payload: {
        receiptId: RECEIPT,
        receiptCode: 'TT-0001',
        customerId: CUSTOMER,
        amount: 5_000_000,
        voucherId: VOUCHER,
        reason: 'Sai số tài khoản',
        actorUserId: ACCOUNTANT,
        actorName: 'Kế toán Lan',
        recipientUserIds: [COLLECTOR, OWNER],
        deepLink: `/modules/crm#receivables/${CUSTOMER}?receipt=${RECEIPT}`,
      },
    });
    expect(String((events[0].payload as Record<string, unknown>).summary)).toContain('Kế toán Lan đã trả lại lần thu TT-0001');
    expect(String((events[0].payload as Record<string, unknown>).summary)).toContain('Lý do: Sai số tài khoản');
    // Tên kế toán ghi kèm nhật ký để CRM hiện được người trả lại.
    const audit = fake.calls.find((call) => call.sql.includes('INSERT INTO crm_schema.audit_log'));
    expect(JSON.parse(String(audit?.values[7]))).toMatchObject({ actorName: 'Kế toán Lan' });
    expect(fake.transactions()).toBe(1);
  });

  it('nhận trùng sự kiện trả lại (lần thu đã Bị trả lại): không đổi gì, không báo lại', async () => {
    const fake = fakeDatabase(receipt('RETURNED'));
    const outcome = await applyFinanceVoucherEvent(fake.database, TENANT, 'finance.voucher.returned', { ...source, reason: 'x', actorId: ACCOUNTANT });
    expect(outcome).toBe('ignored');
    expect(fake.outbox()).toHaveLength(0);
  });

  it('ghi sổ: crm.receipt.posted, có người ghi sổ và mã phiếu; người thu chính là kế toán thì chỉ báo người phụ trách', async () => {
    const fake = fakeDatabase(receipt('VOUCHER_DRAFT', { created_by: ACCOUNTANT }));
    await applyFinanceVoucherEvent(fake.database, TENANT, 'finance.voucher.posted', {
      ...source,
      voucherCode: 'PT-2611-0001',
      postedAt: '2026-11-21T02:00:00.000Z',
      postedBy: ACCOUNTANT,
      postedByName: 'Kế toán Lan',
    });
    const events = fake.outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'crm.receipt.posted',
      payload: { voucherCode: 'PT-2611-0001', actorUserId: ACCOUNTANT, actorName: 'Kế toán Lan', recipientUserIds: [OWNER] },
    });
    expect(String((events[0].payload as Record<string, unknown>).summary)).toContain('Kế toán Lan đã ghi sổ lần thu TT-0001 (5.000.000 đ)');
  });

  it('ghi sổ nhận trùng (đã ghi sổ): không báo lại', async () => {
    const fake = fakeDatabase(receipt('POSTED'));
    expect(await applyFinanceVoucherEvent(fake.database, TENANT, 'finance.voucher.posted', { ...source, postedBy: ACCOUNTANT })).toBe('ignored');
    expect(fake.outbox()).toHaveLength(0);
  });

  it('đảo phiếu: crm.receipt.reversed kèm lý do; nhận trùng không báo lại', async () => {
    const fake = fakeDatabase(receipt('POSTED', { finance_voucher_code: 'PT-2611-0001' }));
    await applyFinanceVoucherEvent(fake.database, TENANT, 'finance.voucher.status-changed', {
      ...source,
      status: 'REVERSED',
      summary: 'Kế toán Lan đã huỷ và đảo bút toán phiếu thu PT-2611-0001. Ghi chú: Khách chuyển nhầm',
      actorUserId: ACCOUNTANT,
    });
    const events = fake.outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'crm.receipt.reversed',
      payload: { voucherCode: 'PT-2611-0001', actorUserId: ACCOUNTANT, recipientUserIds: [COLLECTOR, OWNER] },
    });
    expect(String((events[0].payload as Record<string, unknown>).reason)).toContain('Khách chuyển nhầm');

    const replay = fakeDatabase(receipt('REVERSED'));
    await applyFinanceVoucherEvent(replay.database, TENANT, 'finance.voucher.status-changed', { ...source, status: 'REVERSED', actorUserId: ACCOUNTANT });
    expect(replay.outbox()).toHaveLength(0);
  });

  it('sự kiện của phiếu không thuộc Bán hàng: bỏ qua, không mở transaction', async () => {
    const fake = fakeDatabase(receipt('VOUCHER_DRAFT'));
    expect(await applyFinanceVoucherEvent(fake.database, TENANT, 'finance.voucher.returned', { sourceModule: 'procedure-engine', sourceRef: RECEIPT })).toBe(
      'ignored',
    );
    expect(fake.transactions()).toBe(0);
  });
});
