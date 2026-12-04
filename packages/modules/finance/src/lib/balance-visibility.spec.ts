import 'reflect-metadata';
import { FinanceApplication } from './application/finance.application.js';
import type { FinanceActor } from './domain/finance.access.js';
import { FakeFinanceStorage, TestFinanceDatabase } from './finance-test-support.js';
import type { Db } from './infrastructure/finance.database.js';
import { applyStoredResult } from './infrastructure/procedure-links.store.js';
import { sourceReversalCheck } from './infrastructure/voucher-sources.store.js';
import type { Row } from './infrastructure/vouchers.store.js';

/** Số dư tài khoản chỉ tới người được xem số dư, kể cả khi nằm trong câu báo không đủ tiền. */

const TENANT = '10000000-0000-4000-8000-000000000001';
const REQUESTER = '5b7f3c1e-2d4a-4b6c-8e9f-0a1b2c3d4e5f';
const VOUCHER = '7d9b5e30-4f6c-4d8e-8a1b-2c3d4e5f6071';
const LINK = 'f1e2d3c4-b5a6-4978-8a9b-0c1d2e3f4a5b';
const INSTANCE = 'a1e2d3c4-b5a6-4978-8a9b-0c1d2e3f4a5c';
const ACCOUNT = '8e0c6f41-5a7d-4e9f-9b2c-3d4e5f607182';

const REASON = 'Số dư VCB 0071 không đủ';
const FULL = `${REASON}: hiện có 1.234.567,5, cần 5.000.000.`;
const PLAIN = `${REASON}.`;

const actor = (permissions: string[]): FinanceActor => ({ tenantId: TENANT, userId: REQUESTER, displayName: 'Lan', permissions });
const requester = actor(['finance.payment.create']);
const approver = actor(['finance.payment.approve']);

type Handler = [match: string, rows: Row[]];

/** Db giả: câu lệnh chứa `match` trả `rows`, câu khác trả rỗng; ghi lại mọi câu lệnh. */
function fakeDb(handlers: Handler[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const db = {
    query: jest.fn(async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      const rows = handlers.find(([match]) => sql.includes(match))?.[1] ?? [];
      return { rows, rowCount: rows.length };
    }),
    release: jest.fn(),
  };
  return { db: db as unknown as Db, pool: { ...db, connect: async () => db }, calls };
}

const account: Handler = [
  'FROM finance_schema.accounts a',
  [{ id: ACCOUNT, name: 'VCB 0071', is_active: true, allow_negative: false, opening_date: '2026-01-01', balance: '1234567.5' }],
];
const voucher = (over: Row = {}): Row => ({
  id: VOUCHER,
  kind: 'PAYMENT',
  code: 'PC-2611-0001',
  official_code: 'PC-2611-0001',
  content: 'Mua vật tư',
  total_amount: '5000000',
  status: 'PENDING',
  approval_mode: 'PROCEDURE',
  created_by: REQUESTER,
  created_by_name: 'Lan',
  posting_date: '2026-11-20',
  voucher_date: '2026-11-20',
  created_at: '2026-11-20T01:00:00Z',
  updated_at: '2026-11-20T01:00:00Z',
  account_id: ACCOUNT,
  dest_account_id: null,
  revision: 1,
  ...over,
});
const link: Row = { id: LINK, voucher_id: VOUCHER, revision: 1, result: 'completed', sync_status: 'RUNNING', initiated_by: REQUESTER };

const appWith = (pool: unknown) => new FinanceApplication(new TestFinanceDatabase(pool as never), new FakeFinanceStorage());

it('API tài khoản: người chỉ được lập phiếu không nhận số dư, kể cả số dư đầu kỳ', async () => {
  const row = { id: ACCOUNT, currency: 'VND', opening_balance: '1234567', balance: '1234567', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
  const app = appWith(fakeDb([['FROM finance_schema.accounts a', [row]]]).pool);
  for (const seen of [(await app.accounts(requester, false))[0], await app.account(requester, ACCOUNT)])
    expect(seen).toMatchObject({ id: ACCOUNT, openingBalance: null, balance: null });
  expect((await app.accounts(approver, false))[0]).toMatchObject({ openingBalance: 1_234_567, balance: 1_234_567 });
});

describe('quy trình đã duyệt nhưng không đủ tiền để ghi sổ', () => {
  it('thông báo: người lập chỉ nhận lý do, người duyệt nhận đủ số; phiếu vẫn lưu câu đầy đủ', async () => {
    const { db, calls } = fakeDb([
      ['FROM finance_schema.procedure_links', [link]],
      ['FROM finance_schema.vouchers', [voucher()]],
      account,
    ]);
    expect(await applyStoredResult(db as never, TENANT, LINK)).toBe('conflict');

    const summary = (type: string) =>
      calls
        .filter((call) => call.sql.includes('outbox_events') && call.values[2] === type)
        .map((call) => JSON.parse(String(call.values[4])).payload.summary as string);
    const head = 'Phiếu chi PC-2611-0001 (5.000.000 đ) đã được quy trình duyệt nhưng chưa ghi sổ được: ';
    expect(summary('finance.voucher.needs-attention')).toEqual([head + PLAIN]);
    expect(summary('finance.voucher.needs-attention-approvers')).toEqual([head + FULL]);
    expect(calls.find((call) => call.sql.includes(`sync_status='CONFLICT'`))?.values[2]).toBe(FULL);
  });

  it('API phiếu: lỗi, lỗi đảo và nhật ký bỏ con số với người không xem được số dư', async () => {
    const { pool } = fakeDb([
      ['FROM finance_schema.procedure_links', [{ ...link, sync_status: 'CONFLICT', last_error: FULL }]],
      ['FROM finance_schema.voucher_events', [{ id: 'e1', action: 'UPDATED', note: `Chưa đảo được phiếu theo hồ sơ QT-9: ${FULL}`, created_at: '2026-11-20T01:00:00Z' }]],
      ['LEFT JOIN finance_schema.reasons', [voucher()]],
    ]);
    const seen = async (who: FinanceActor) => {
      const result = await appWith(pool).voucher(who, VOUCHER);
      return [result.procedure?.lastError, result.events[0].note];
    };
    expect(await seen(requester)).toEqual([PLAIN, `Chưa đảo được phiếu theo hồ sơ QT-9: ${PLAIN}`]);
    expect(await seen(approver)).toEqual([FULL, `Chưa đảo được phiếu theo hồ sơ QT-9: ${FULL}`]);
  });

  it('API phiếu có nguồn: lỗi đảo theo hồ sơ theo cùng luật', async () => {
    const { pool } = fakeDb([
      ['LEFT JOIN finance_schema.reasons', [voucher({ status: 'APPROVED', approval_mode: 'INHERITED' })]],
      ['SELECT * FROM finance_schema.voucher_sources', [{ voucher_id: VOUCHER, instance_id: INSTANCE, instance_code: 'QT-9', status: 'REVERSAL_PENDING', reversal_error: FULL }]],
    ]);
    const seen = async (who: FinanceActor) => (await appWith(pool).voucher(who, VOUCHER)).source?.reversalError;
    expect(await seen(requester)).toBe(PLAIN);
    expect(await seen(approver)).toBe(FULL);
  });
});

describe('đảo phiếu thu khi tài khoản không đủ tiền', () => {
  const receipt = voucher({ kind: 'RECEIPT', status: 'APPROVED', approval_mode: 'DIRECT', posted_at: '2026-11-20T01:00:00Z' });

  it.each(['reverse', 'cancel'] as const)('%s: người chỉ có quyền đảo nhận lỗi không có con số, người duyệt nhận đủ', async (action) => {
    const run = (permissions: string[]) => {
      const app = appWith(fakeDb([['FROM finance_schema.vouchers', [receipt]], account]).pool);
      return action === 'reverse' ? app.reverse(actor(permissions), VOUCHER, 'Thu nhầm') : app.cancel(actor(permissions), {}, VOUCHER, 'Thu nhầm');
    };
    await expect(run(['finance.receipt.reverse'])).rejects.toMatchObject({ code: 'FINANCE_INSUFFICIENT_BALANCE', status: 409, message: PLAIN });
    await expect(run(['finance.receipt.reverse', 'finance.receipt.approve'])).rejects.toMatchObject({ message: FULL });
  });

  it('Quy trình hỏi trước khi huỷ hiệu lực hồ sơ: lý do không có con số vì không biết người xem là ai', async () => {
    const { db } = fakeDb([
      ['to_regclass', [{ relation: 'finance_schema.voucher_sources' }]],
      ['FROM finance_schema.voucher_sources', [{ voucher_id: VOUCHER }]],
      ['FROM finance_schema.vouchers', [receipt]],
      account,
    ]);
    expect(await sourceReversalCheck(db, TENANT, INSTANCE)).toEqual({
      allowed: false,
      reason: 'Số dư VCB 0071 không đủ để đảo phiếu PC-2611-0001. Mở khoá sổ hoặc bổ sung số dư rồi huỷ hiệu lực lại.',
    });
  });
});
