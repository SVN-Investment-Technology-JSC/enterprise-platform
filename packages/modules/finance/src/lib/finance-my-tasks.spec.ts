import { FinanceApplication } from './application/finance.application.js';
import type { FinanceActor } from './domain/finance.access.js';
import { FinanceError } from './domain/finance.error.js';
import { FakeFinanceStorage, TestFinanceDatabase } from './finance-test-support.js';
import { listVoucherTasks } from './infrastructure/vouchers.store.js';
import type { Db } from './infrastructure/finance.database.js';
import type { Pool } from 'pg';

/**
 * "Phiếu cần tôi xử lý" (thẻ ở Bảng điều khiển): chờ duyệt + chờ ghi sổ, theo đúng quyền duyệt từng loại phiếu.
 * Cơ sở dữ liệu giả ghi lại câu SQL để kiểm phạm vi; kiểm trên DB thật ở finance-sources.integration.spec.ts.
 */
type Call = { sql: string; params: unknown[] };

const USER = '11111111-1111-4111-8111-111111111111';
const actor = (permissions: string[]): FinanceActor => ({ tenantId: 'tenant', userId: USER, displayName: 'Kế toán', permissions });

function voucherRow(over: Record<string, unknown> = {}) {
  return {
    id: 'a0000000-0000-4000-8000-000000000001',
    kind: 'PAYMENT',
    code: 'NHAP_PC_2612_0001',
    voucher_date: '2026-12-01',
    posting_date: '2026-12-01',
    content: 'Thanh toán tiền in ấn',
    total_amount: '2500000',
    status: 'PENDING',
    approval_mode: 'DIRECT',
    created_by: '22222222-2222-4222-8222-222222222222',
    created_by_name: 'Người lập',
    created_at: '2026-12-01T01:00:00.000Z',
    updated_at: '2026-12-01T01:00:00.000Z',
    ...over,
  };
}

function setup(data: { selfApproval?: boolean; counts?: { kind: string; n: number }[]; candidates?: Record<string, unknown>[]; rows?: Record<string, unknown>[] } = {}) {
  const calls: Call[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('FROM finance_schema.settings')) return { rows: [{ allow_self_approval: Boolean(data.selfApproval) }] };
    if (sql.includes('FROM finance_schema.voucher_sources s JOIN')) return { rows: data.candidates ?? [] };
    if (sql.includes('GROUP BY v.kind')) return { rows: data.counts ?? [] };
    return { rows: data.rows ?? [] };
  });
  const app = new FinanceApplication(new TestFinanceDatabase({ query } as unknown as Pool), new FakeFinanceStorage());
  return { app, calls };
}
const listCalls = (calls: Call[]) => calls.filter((call) => call.sql.includes('v.approval_mode'));

describe('FinanceApplication.myTasks', () => {
  it('người không có quyền Tài chính nào bị từ chối', async () => {
    const { app, calls } = setup();
    await expect(app.myTasks(actor(['hrm.read']))).rejects.toThrow(FinanceError);
    await expect(app.myTasks(actor([]))).rejects.toThrow('Bạn không có quyền sử dụng Tài chính.');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['chỉ lập phiếu', ['finance.payment.create', 'finance.receipt.create']],
    ['chỉ xem toàn bộ', ['finance.read']],
    ['chỉ xem báo cáo', ['finance.report.read']],
    ['chỉ quản lý tài khoản', ['finance.account.manage']],
  ])('có quyền Tài chính nhưng không duyệt loại phiếu nào (%s): canProcess = false, không truy vấn phiếu', async (_name, permissions) => {
    const { app, calls } = setup({ counts: [{ kind: 'PAYMENT', n: 9 }], rows: [voucherRow()] });
    await expect(app.myTasks(actor(permissions))).resolves.toEqual({ canProcess: false, total: 0, items: [], groups: [] });
    expect(calls).toHaveLength(0);
  });

  it('người duyệt nhưng chưa có phiếu nào chờ: thẻ rỗng, không đọc danh sách phiếu', async () => {
    const { app, calls } = setup();
    await expect(app.myTasks(actor(['finance.payment.approve']))).resolves.toEqual({ canProcess: true, total: 0, items: [], groups: [] });
    expect(listCalls(calls).filter((call) => call.sql.includes('SELECT v.*'))).toHaveLength(0);
  });

  it('chờ duyệt: chỉ loại phiếu mình duyệt được, bỏ phiếu mình lập khi chưa cho tự duyệt, trả số đếm theo nhóm và phiếu đầu', async () => {
    const { app, calls } = setup({
      counts: [
        { kind: 'PAYMENT', n: 7 },
        { kind: 'RECEIPT', n: 2 },
      ],
      rows: [voucherRow(), voucherRow({ id: 'a0000000-0000-4000-8000-000000000002', kind: 'RECEIPT', code: 'NHAP_PT_2612_0001', content: '', counterparty_name: 'Công ty A', total_amount: '100' })],
    });
    const result = await app.myTasks(actor(['finance.payment.approve', 'finance.receipt.approve', 'finance.voucher.source.process']), 5);

    expect(result.canProcess).toBe(true);
    expect(result.total).toBe(9);
    expect(result.groups).toEqual([
      { kind: 'PAYMENT', task: 'to-approve', total: 7, path: '/modules/finance/payments?scope=to-approve' },
      { kind: 'RECEIPT', task: 'to-approve', total: 2, path: '/modules/finance/receipts?scope=to-approve' },
    ]);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      kind: 'PAYMENT',
      task: 'to-approve',
      code: 'NHAP_PC_2612_0001',
      title: 'Thanh toán tiền in ấn',
      createdByName: 'Người lập',
      amount: 2_500_000,
      voucherDate: '2026-12-01',
      status: 'PENDING',
      path: '/modules/finance/payments/a0000000-0000-4000-8000-000000000001',
    });
    // Nội dung trống thì lấy tên đối tượng làm tiêu đề.
    expect(result.items[1].title).toBe('Công ty A');

    const count = calls.find((call) => call.sql.includes('GROUP BY v.kind'));
    // Chỉ hai loại phiếu mình duyệt được (không có TRANSFER), loại trừ phiếu của chính mình (cài đặt chưa cho tự duyệt).
    expect(count?.params).toEqual(['tenant', ['RECEIPT', 'PAYMENT'], USER, false]);
    expect(count?.sql).toContain("v.status = 'PENDING' AND v.approval_mode = 'DIRECT'");
    // Chỉ hỏi ứng viên ghi sổ của phiếu thu và phiếu chi; lệnh chuyển tiền không đi qua quy trình.
    expect(calls.filter((call) => call.sql.includes('voucher_sources s JOIN'))).toHaveLength(2);
  });

  it('cài đặt cho tự duyệt thì phiếu của chính mình vẫn tính', async () => {
    const { app, calls } = setup({ selfApproval: true, counts: [{ kind: 'PAYMENT', n: 1 }], rows: [voucherRow()] });
    await app.myTasks(actor(['finance.payment.approve']));
    expect(calls.find((call) => call.sql.includes('GROUP BY v.kind'))?.params).toEqual(['tenant', ['PAYMENT'], USER, true]);
  });

  it('chờ ghi sổ: phiếu từ quy trình được giao thẳng cho mình; cần cả quyền duyệt loại phiếu và quyền xử lý phiếu có nguồn', async () => {
    const candidate = { voucher_id: 'b0000000-0000-4000-8000-000000000001', instance_id: 'i1', step_instance_id: 's1', activation: 1, assignee_ids: [USER], assignee_subjects: [], source_module: 'procedure-engine', snapshot: {} };
    const others = { ...candidate, voucher_id: 'b0000000-0000-4000-8000-000000000002', assignee_ids: ['someone-else'] };
    const sourced = voucherRow({ id: candidate.voucher_id, status: 'DRAFT', approval_mode: 'INHERITED', code: 'NHAP_PC_2612_0009' });

    const allowed = setup({ candidates: [candidate, others], rows: [sourced] });
    const result = await allowed.app.myTasks(actor(['finance.payment.approve', 'finance.voucher.source.process']));
    expect(result.total).toBe(1);
    expect(result.groups).toEqual([{ kind: 'PAYMENT', task: 'to-post', total: 1, path: '/modules/finance/payments?scope=to-post' }]);
    expect(result.items).toMatchObject([{ id: candidate.voucher_id, task: 'to-post' }]);
    // Chỉ id được giao cho mình đi vào truy vấn lấy phiếu.
    const itemQuery = allowed.calls.find((call) => call.sql.includes('SELECT v.*'));
    expect(itemQuery?.params[4]).toEqual([candidate.voucher_id]);

    // Có quyền duyệt nhưng không có quyền xử lý phiếu có nguồn: không có việc ghi sổ.
    const noProcess = setup({ candidates: [candidate] });
    await expect(noProcess.app.myTasks(actor(['finance.payment.approve']))).resolves.toMatchObject({ canProcess: true, total: 0 });
    // Có quyền xử lý phiếu có nguồn nhưng không duyệt phiếu chi: không có việc (và không có candidate nào được hỏi).
    const noApprove = setup({ candidates: [candidate] });
    await expect(noApprove.app.myTasks(actor(['finance.read', 'finance.voucher.source.process']))).resolves.toEqual({ canProcess: false, total: 0, items: [], groups: [] });
    expect(noApprove.calls).toHaveLength(0);
  });

  it('quản trị tenant duyệt được mọi loại phiếu; lệnh chuyển tiền không có việc ghi sổ', async () => {
    const { app, calls } = setup({ counts: [{ kind: 'TRANSFER', n: 1 }], rows: [voucherRow({ kind: 'TRANSFER' })] });
    const result = await app.myTasks(actor(['tenant.manage']));
    expect(result.groups).toEqual([{ kind: 'TRANSFER', task: 'to-approve', total: 1, path: '/modules/finance/transfers?scope=to-approve' }]);
    expect(calls.find((call) => call.sql.includes('GROUP BY v.kind'))?.params[1]).toEqual(['RECEIPT', 'PAYMENT', 'TRANSFER']);
    expect(calls.filter((call) => call.sql.includes('voucher_sources s JOIN'))).toHaveLength(2);
  });

  it('giới hạn số dòng trong khoảng 1 đến 20', async () => {
    const { app, calls } = setup({ counts: [{ kind: 'PAYMENT', n: 50 }], rows: [voucherRow()] });
    for (const [input, expected] of [[undefined, 5], [0, 5], [3, 3], [999, 20], [Number.NaN, 5]] as const) {
      calls.length = 0;
      await app.myTasks(actor(['finance.payment.approve']), input);
      expect(calls.find((call) => call.sql.includes('SELECT v.*'))?.params.at(-1)).toBe(expected);
    }
  });
});

describe('listVoucherTasks: tiền của phiếu', () => {
  it('chỉ trả số tiền khi người xem được phiếu theo quy tắc xem phiếu của Tài chính', async () => {
    const db = {
      query: jest.fn(async (sql: string) => (sql.includes('GROUP BY v.kind') ? { rows: [{ kind: 'PAYMENT', n: 1 }] } : { rows: [voucherRow()] })),
    } as unknown as Db;
    const scope = { approveKinds: ['PAYMENT'] as const, allowSelfApproval: false, toPostIds: {}, limit: 5 };
    // Người duyệt phiếu chi xem được phiếu chi.
    const approver = await listVoucherTasks(db, 'tenant', actor(['finance.payment.approve']), scope);
    expect(approver.items[0].amount).toBe(2_500_000);
    // Quyền không còn xem được phiếu (ví dụ quyền vừa bị thu hồi giữa chừng): số tiền bị ẩn.
    const revoked = await listVoucherTasks(db, 'tenant', actor([]), scope);
    expect(revoked.items[0].amount).toBeNull();
  });
});
