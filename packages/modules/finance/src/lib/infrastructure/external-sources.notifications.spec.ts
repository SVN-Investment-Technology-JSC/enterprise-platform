import type { FinanceActor } from '../domain/finance.access.js';
import { FinanceError } from '../domain/finance.error.js';
import { FINANCE_SYSTEM_ACTOR_ID } from '../domain/procedure-attributes.js';
import { applyExternalSourceRequest, cancelExternalSource, parseExternalSourceRequest, planExternalVoucher } from './external-sources.store.js';
import type { Db } from './finance.database.js';
import { cancelSourcedVoucher, postSourcedVoucher } from './voucher-sources.store.js';
import { reverseVoucher, sourceRequester } from './voucher-workflow.js';
import { canViewVoucher, mapSummary, type Row } from './vouchers.store.js';

/**
 * Phiếu thu tự động từ lần thu của CRM: thông báo người duyệt phiếu thu khi phiếu vào hàng chờ (cùng giao dịch), không báo
 * người đề nghị qua Tài chính, tách "Người lập" (hệ thống) khỏi "Người đề nghị" (người thu bên CRM).
 */

const TENANT = '10000000-0000-4000-8000-000000000001';
const COLLECTOR = '5b7f3c1e-2d4a-4b6c-8e9f-0a1b2c3d4e5f';
const ACCOUNTANT = '6c8a4d2f-3e5b-4c7d-9f0a-1b2c3d4e5f60';
const VOUCHER = '7d9b5e30-4f6c-4d8e-8a1b-2c3d4e5f6071';
const RECEIPT = 'f1e2d3c4-b5a6-4978-8a9b-0c1d2e3f4a5b';
const ACCOUNT = '8e0c6f41-5a7d-4e9f-9b2c-3d4e5f607182';

interface Call {
  readonly sql: string;
  readonly values: readonly unknown[];
}

type Handler = (sql: string, values: readonly unknown[]) => Row[] | undefined;

/** Db giả: ghi lại mọi câu lệnh (cùng một "giao dịch"), trả dòng theo các handler; câu không khớp trả rỗng. */
function fakeDb(handlers: Handler[]): { db: Db; calls: Call[]; outbox: () => Record<string, unknown>[] } {
  const calls: Call[] = [];
  const db = {
    query: jest.fn(async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      for (const handler of handlers) {
        const rows = handler(sql, values);
        if (rows) return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    }),
  } as unknown as Db;
  const outbox = () =>
    calls
      .filter((call) => call.sql.includes('integration_schema.outbox_events'))
      .map((call) => JSON.parse(String(call.values[4])) as Record<string, unknown>);
  return { db, calls, outbox };
}

const request = (over: Record<string, unknown> = {}) =>
  parseExternalSourceRequest({
    idempotencyKey: `crm-receipt:${RECEIPT}`,
    sourceModule: 'crm',
    sourceRef: RECEIPT,
    sourceCode: 'TT-0001',
    kind: 'RECEIPT',
    amount: 5_000_000,
    content: 'Thu tiền khách hàng KH01 - Công ty A (lần thu TT-0001)',
    counterpartyName: 'Công ty A',
    voucherDate: '2026-11-20',
    initiatedBy: COLLECTOR,
    initiatedByName: 'Nguyễn Văn Thu',
    ...over,
  });

const voucherRow = (over: Partial<Row> = {}): Row => ({
  id: VOUCHER,
  tenant_id: TENANT,
  kind: 'RECEIPT',
  code: 'NHAP_PT_2611_0001',
  content: 'Thu tiền khách hàng KH01',
  total_amount: '5000000',
  status: 'DRAFT',
  approval_mode: 'INHERITED',
  created_by: FINANCE_SYSTEM_ACTOR_ID,
  created_by_name: 'Tự động từ CRM',
  posting_date: '2026-11-20',
  voucher_date: '2026-11-20',
  account_id: ACCOUNT,
  dest_account_id: null,
  revision: 1,
  ...over,
});

const sourceRow = (over: Partial<Row> = {}): Row => ({
  voucher_id: VOUCHER,
  tenant_id: TENANT,
  source_module: 'crm',
  source_ref: RECEIPT,
  instance_id: null,
  step_instance_id: null,
  instance_code: 'TT-0001',
  activation: 1,
  status: 'OPEN',
  snapshot: { requestedBy: COLLECTOR, requestedByName: 'Nguyễn Văn Thu' },
  locked_fields: ['amount'],
  ...over,
});

const accountant: FinanceActor = { tenantId: TENANT, userId: ACCOUNTANT, displayName: 'Kế toán Lan', permissions: ['finance.receipt.approve', 'finance.receipt.reverse', 'finance.receipt.delete', 'finance.voucher.source.process'] };

describe('phiếu thu từ CRM vào hàng chờ: báo người duyệt phiếu thu trong cùng giao dịch', () => {
  it('tạo mới: người lập là hệ thống, người đề nghị lưu ở snapshot, phát finance.approval.requested với quyền duyệt phiếu thu', async () => {
    const req = request();
    const plan = await planExternalVoucher(req, jest.fn(), '2026-11-20');
    const { db, calls, outbox } = fakeDb([
      (sql) => (sql.includes('code_counters') ? [{ last_value: 1 }] : undefined),
      (sql) => (sql.includes('INSERT INTO finance_schema.vouchers') ? [{ id: VOUCHER }] : undefined),
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2') ? [voucherRow()] : undefined),
    ]);

    const result = await applyExternalSourceRequest(db, TENANT, req, plan);

    expect(result).toEqual({ voucherId: VOUCHER, outcome: 'created' });
    const insert = calls.find((call) => call.sql.includes('INSERT INTO finance_schema.vouchers'));
    expect(insert?.values).toEqual(expect.arrayContaining([FINANCE_SYSTEM_ACTOR_ID, 'Tự động từ CRM']));
    expect(insert?.values).not.toContain(COLLECTOR);
    const source = calls.find((call) => call.sql.includes('INSERT INTO finance_schema.voucher_sources'));
    const snapshot = JSON.parse(String(source?.values[8]));
    expect(snapshot).toMatchObject({ requestedBy: COLLECTOR, requestedByName: 'Nguyễn Văn Thu', sourceModule: 'crm', sourceCode: 'TT-0001' });

    const events = outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'finance.approval.requested',
      tenantId: TENANT,
      payload: {
        voucherId: VOUCHER,
        approvalPermissions: ['finance.receipt.approve', 'finance.manage'],
        actorUserId: COLLECTOR,
        title: 'Phiếu thu từ CRM chờ ghi sổ',
        deepLink: `/modules/finance/receipts/${VOUCHER}`,
      },
    });
    expect(String((events[0].payload as Record<string, unknown>).summary)).toContain('từ lần thu TT-0001 của CRM do Nguyễn Văn Thu đề nghị đang chờ ghi sổ');
    // Cùng giao dịch: sự kiện ghi sau khi nguồn đã ghi, qua cùng một kết nối.
    expect(calls.findIndex((call) => call.sql.includes('outbox_events'))).toBeGreaterThan(
      calls.findIndex((call) => call.sql.includes('INSERT INTO finance_schema.voucher_sources')),
    );
  });

  it('gửi lại sau khi bị trả lại: mở lại phiếu và báo lại (mỗi lần một sự kiện riêng)', async () => {
    const req = request({ idempotencyKey: `crm-receipt:${RECEIPT}:2`, amount: 4_500_000 });
    const plan = await planExternalVoucher(req, jest.fn(), '2026-11-20');
    const { db, outbox } = fakeDb([
      (sql) => (sql.includes('source_ref=$3 FOR UPDATE') ? [sourceRow({ status: 'RETURNED' })] : undefined),
      (sql) => (sql.startsWith('SELECT status FROM finance_schema.vouchers') ? [{ status: 'DRAFT' }] : undefined),
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2') ? [voucherRow({ total_amount: '4500000' })] : undefined),
    ]);

    const result = await applyExternalSourceRequest(db, TENANT, req, plan);

    expect(result.outcome).toBe('reopened');
    const events = outbox();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'finance.approval.requested',
      payload: { actorUserId: COLLECTOR, title: 'Phiếu thu từ CRM được gửi lại, chờ ghi sổ', approvalPermissions: ['finance.receipt.approve', 'finance.manage'] },
    });
    expect(String((events[0].payload as Record<string, unknown>).summary)).toContain('đã được sửa và gửi lại');
  });

  it('gửi lặp cùng khoá cùng nội dung: trả phiếu cũ, không báo lại', async () => {
    const req = request();
    const plan = await planExternalVoucher(req, jest.fn(), '2026-11-20');
    const { db, outbox } = fakeDb([
      (sql) => (sql.includes('idempotency_key=$2') ? [{ voucher_id: VOUCHER, request_hash: req.requestHash }] : undefined),
    ]);
    expect((await applyExternalSourceRequest(db, TENANT, req, plan)).outcome).toBe('replayed');
    expect(outbox()).toHaveLength(0);
  });
});

describe('người đề nghị khác người lập', () => {
  it('đọc người đề nghị từ snapshot; phiếu cũ không có snapshot thì là người lập; nguồn Quy trình không có', () => {
    expect(sourceRequester(sourceRow(), voucherRow())).toEqual({ userId: COLLECTOR, name: 'Nguyễn Văn Thu' });
    expect(sourceRequester(sourceRow({ snapshot: {} }), voucherRow({ created_by: COLLECTOR, created_by_name: 'Thu cũ' }))).toEqual({
      userId: COLLECTOR,
      name: 'Thu cũ',
    });
    expect(sourceRequester(sourceRow({ source_module: 'procedure-engine' }), voucherRow({ created_by: COLLECTOR }))).toBeNull();
  });

  it('danh sách hiện "Tự động từ CRM" kèm người đề nghị, kể cả phiếu cũ ghi người thu là người lập', () => {
    const fresh = mapSummary(voucherRow({ source_module_ref: 'crm', source_requested_by_name: 'Nguyễn Văn Thu', voucher_date: '2026-11-20', created_at: '2026-11-20T01:00:00Z', updated_at: '2026-11-20T01:00:00Z' }));
    expect(fresh).toMatchObject({ createdBy: FINANCE_SYSTEM_ACTOR_ID, createdByName: 'Tự động từ CRM', requestedByName: 'Nguyễn Văn Thu' });
    const legacy = mapSummary(
      voucherRow({ source_module_ref: 'crm', created_by: COLLECTOR, created_by_name: 'Thu cũ', created_at: '2026-11-20T01:00:00Z', updated_at: '2026-11-20T01:00:00Z' }),
    );
    expect(legacy).toMatchObject({ createdBy: FINANCE_SYSTEM_ACTOR_ID, createdByName: 'Tự động từ CRM', requestedByName: 'Thu cũ' });
    const normal = mapSummary(voucherRow({ approval_mode: 'DIRECT', created_by: ACCOUNTANT, created_by_name: 'Lan', created_at: '2026-11-20T01:00:00Z', updated_at: '2026-11-20T01:00:00Z' }));
    expect(normal).toMatchObject({ createdBy: ACCOUNTANT, createdByName: 'Lan' });
    expect(normal.requestedByName).toBeUndefined();
  });

  it('quy tắc người lập không cho người đề nghị bên CRM xem phiếu; phiếu thường và phiếu Quy trình giữ như cũ', () => {
    const collector: FinanceActor = { tenantId: TENANT, userId: COLLECTOR, displayName: 'Thu', permissions: ['finance.receipt.create'] };
    expect(canViewVoucher(collector, voucherRow({ created_by: COLLECTOR, source_module_ref: 'crm' }))).toBe(false);
    expect(canViewVoucher(collector, voucherRow({ created_by: COLLECTOR, source_module_ref: 'procedure-engine' }))).toBe(true);
    expect(canViewVoucher(collector, voucherRow({ created_by: COLLECTOR, approval_mode: 'DIRECT', source_module_ref: null }))).toBe(true);
    // Người duyệt phiếu thu vẫn thấy phiếu nguồn CRM như trước.
    expect(canViewVoucher(accountant, voucherRow({ source_module_ref: 'crm' }))).toBe(true);
  });
});

describe('ghi sổ phiếu nguồn CRM: không tự ghi sổ phiếu do mình đề nghị', () => {
  const NEXT = new Error('đã qua bước kiểm tự duyệt');
  const postDb = (source: Row, voucher: Row) =>
    fakeDb([
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE') ? [voucher] : undefined),
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.voucher_sources') ? [source] : undefined),
      (sql) => (sql.includes('finance_schema.settings') ? [{ allow_self_approval: false }] : undefined),
      (sql) => {
        if (sql.includes('finance_schema.voucher_lines') || sql.includes('LEFT JOIN finance_schema.reasons')) throw NEXT;
        return undefined;
      },
    ]).db;

  it('người đề nghị (snapshot) bị chặn dù người lập là hệ thống', async () => {
    const actor: FinanceActor = { ...accountant, userId: COLLECTOR };
    await expect(postSourcedVoucher(postDb(sourceRow(), voucherRow()), TENANT, actor, VOUCHER, { activation: 1 })).rejects.toThrow(
      'Không được tự ghi sổ phiếu do mình đề nghị.',
    );
  });

  it('phiếu cũ (người thu là người lập) cũng bị chặn theo người lập', async () => {
    const actor: FinanceActor = { ...accountant, userId: COLLECTOR };
    const db = postDb(sourceRow({ snapshot: {} }), voucherRow({ created_by: COLLECTOR, source_module_ref: undefined }));
    await expect(postSourcedVoucher(db, TENANT, actor, VOUCHER, { activation: 1 })).rejects.toBeInstanceOf(FinanceError);
  });

  it('kế toán khác người đề nghị đi tiếp', async () => {
    await expect(postSourcedVoucher(postDb(sourceRow(), voucherRow()), TENANT, accountant, VOUCHER, { activation: 1 })).rejects.toBe(NEXT);
  });
});

describe('phiếu nguồn CRM không báo người đề nghị qua Tài chính', () => {
  const statusEvents = (events: Record<string, unknown>[]) => events.filter((event) => event.type === 'finance.voucher.status-changed');

  it('kế toán huỷ phiếu đang chờ: báo CRM trả lại, sự kiện huỷ không có người nhận', async () => {
    const { db, outbox } = fakeDb([
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE') ? [voucherRow({ created_by: COLLECTOR })] : undefined),
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.voucher_sources') ? [sourceRow()] : undefined),
    ]);
    await cancelSourcedVoucher(db, TENANT, accountant, VOUCHER, { activation: 1 }, 'Sai số tiền');
    const events = outbox();
    expect(events.map((event) => event.type)).toEqual(['finance.voucher.returned', 'finance.voucher.status-changed']);
    expect(statusEvents(events)[0].payload).toMatchObject({ status: 'CANCELLED', requesterUserId: null, sourceModule: 'crm', sourceRef: RECEIPT });
  });

  it('CRM huỷ lần thu: phiếu nháp ĐÃ HUỶ, không báo "Phiếu đã bị huỷ" cho người thu', async () => {
    const { db, outbox } = fakeDb([
      (sql) => (sql.startsWith('SELECT voucher_id, instance_code FROM finance_schema.voucher_sources') ? [{ voucher_id: VOUCHER, instance_code: 'TT-0001' }] : undefined),
      (sql) => (sql.startsWith('SELECT code, status FROM finance_schema.vouchers') ? [{ code: 'NHAP_PT_1', status: 'DRAFT' }] : undefined),
      (sql) => (sql.includes("SET status=$3, decided_by=$4") ? [voucherRow({ created_by: COLLECTOR, status: 'CANCELLED' })] : undefined),
      (sql) =>
        sql.includes('FROM finance_schema.voucher_sources s JOIN finance_schema.vouchers v')
          ? [{ voucher_id: VOUCHER, source_status: 'CLOSED', source_module: 'crm', source_ref: RECEIPT, code: 'NHAP_PT_1', status: 'CANCELLED', total_amount: '1' }]
          : undefined,
    ]);
    await cancelExternalSource(db, TENANT, 'crm', RECEIPT, 'Nhập nhầm');
    const [event] = statusEvents(outbox());
    expect(event.payload).toMatchObject({ status: 'CANCELLED', requesterUserId: null, actorUserId: FINANCE_SYSTEM_ACTOR_ID });
  });

  it('đảo phiếu đã ghi sổ: vẫn phát REVERSED cho CRM, không có người nhận bên Tài chính', async () => {
    const { db, outbox } = fakeDb([
      (sql) =>
        sql.startsWith('SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE')
          ? [voucherRow({ status: 'APPROVED', created_by: COLLECTOR, code: 'PT-2611-0001' })]
          : undefined,
      (sql) => (sql.startsWith('SELECT * FROM finance_schema.voucher_sources') ? [sourceRow({ status: 'POSTED' })] : undefined),
      (sql) =>
        sql.includes('FROM finance_schema.accounts a')
          ? [{ id: ACCOUNT, name: 'Quỹ', is_active: true, allow_negative: false, opening_date: '2026-01-01', balance: '9000000' }]
          : undefined,
    ]);
    await reverseVoucher(db, TENANT, accountant, VOUCHER, 'Khách chuyển nhầm');
    const [event] = statusEvents(outbox());
    expect(event.payload).toMatchObject({ status: 'REVERSED', requesterUserId: null, sourceModule: 'crm', sourceRef: RECEIPT, actorUserId: ACCOUNTANT });
  });

  it('phiếu thường vẫn báo người lập như cũ', async () => {
    const { db, outbox } = fakeDb([
      (sql) =>
        sql.startsWith('SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE')
          ? [voucherRow({ status: 'APPROVED', approval_mode: 'DIRECT', created_by: COLLECTOR, code: 'PT-2611-0002' })]
          : undefined,
      (sql) =>
        sql.includes('FROM finance_schema.accounts a')
          ? [{ id: ACCOUNT, name: 'Quỹ', is_active: true, allow_negative: false, opening_date: '2026-01-01', balance: '9000000' }]
          : undefined,
    ]);
    await reverseVoucher(db, TENANT, accountant, VOUCHER, 'Lập trùng');
    const [event] = statusEvents(outbox());
    expect(event.payload).toMatchObject({ status: 'REVERSED', requesterUserId: COLLECTOR });
  });
});
