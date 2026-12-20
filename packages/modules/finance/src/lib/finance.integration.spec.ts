import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { financePeriodOf, type SaveFinanceVoucherRequest } from '@enterprise-platform/contracts-finance';
import type { Pool } from 'pg';
import { FinanceApplication } from './application/finance.application.js';
import { linkProjectAfterApproval } from './infrastructure/voucher-post-approval.store.js';
import type { FinanceActor } from './domain/finance.access.js';
import { todayVn } from './infrastructure/finance.database.js';
import { FakeFinanceStorage, TestFinanceDatabase, dropTestDatabase } from './finance-test-support.js';

const integration = process.env.FINANCE_TEST_ADMIN_URL ? describe : describe.skip;

const CREATE_ALL = ['finance.receipt.create', 'finance.payment.create', 'finance.transfer.create'];
const DELETE_ALL = ['finance.receipt.delete', 'finance.payment.delete', 'finance.transfer.delete'];
const APPROVE_ALL = ['finance.receipt.approve', 'finance.payment.approve', 'finance.transfer.approve', 'finance.read', 'finance.report.read'];

integration('Tài chính: phiếu thu, chi, chuyển tiền và sổ cái (PostgreSQL)', () => {
  const databaseName = 'finance_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const today = todayVn();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: Pool;
  let app: FinanceApplication;
  const storage = new FakeFinanceStorage();

  const actor = (name: string, permissions: string[]): FinanceActor => ({ tenantId, userId: randomUUID(), displayName: name, permissions });
  /** Không có phiên Procedure: các test dùng duyệt trực tiếp nên không gọi sang Procedure. */
  const session = {};
  const accountant = actor('Kế toán viên', [...CREATE_ALL, ...DELETE_ALL]);
  const approver = actor('Kế toán trưởng', [...APPROVE_ALL, ...DELETE_ALL]);
  const reverser = actor('Người đảo phiếu', ['finance.payment.reverse', 'finance.receipt.reverse']);
  const admin2 = actor('Quản trị tài chính', ['finance.manage']);
  const bookLocker = actor('Phụ trách khoá sổ', ['finance.books.lock']);
  // Kế toán kiêm nhiệm vừa lập vừa có quyền duyệt: dùng để kiểm quy tắc không tự duyệt.
  const maker = actor('Kế toán kiêm nhiệm', [...CREATE_ALL, ...APPROVE_ALL, ...DELETE_ALL]);
  const outsider = actor('Nhân viên khác', ['finance.receipt.create']);

  let accountA: string;
  let accountB: string;
  let cash: string;
  let receiptReason: string;
  let paymentReason: string;
  let group: string;

  const line = (description: string, quantity: number, unitAmount: number) => ({ description, quantity, unitAmount, total: 0 });
  const receipt = (over: Partial<SaveFinanceVoucherRequest> = {}): SaveFinanceVoucherRequest => ({
    kind: 'RECEIPT',
    voucherDate: today,
    postingDate: today,
    content: 'Thu tiền hàng',
    reasonId: receiptReason,
    accountId: accountA,
    counterpartyGroupId: group,
    counterpartyName: 'Công ty Khách A',
    lines: [line('Hàng A', 2, 150_000)],
    ...over,
  });
  const payment = (amount: number, over: Partial<SaveFinanceVoucherRequest> = {}): SaveFinanceVoucherRequest => ({
    kind: 'PAYMENT',
    voucherDate: today,
    postingDate: today,
    content: 'Chi văn phòng phẩm',
    reasonId: paymentReason,
    accountId: accountA,
    counterpartyGroupId: group,
    // Tài khoản chi mặc định là tài khoản ngân hàng: phiếu chi chuyển khoản cần số tài khoản và ngân hàng người nhận.
    counterpartyName: 'Cửa hàng VPP',
    counterpartyAccountNo: '0123456789',
    counterpartyBank: 'ACB',
    lines: [line('Giấy in', 1, amount)],
    ...over,
  });
  const transfer = (amount: number, from: string, to: string): SaveFinanceVoucherRequest => ({
    kind: 'TRANSFER',
    voucherDate: today,
    postingDate: today,
    content: 'Chuyển quỹ',
    accountId: from,
    destAccountId: to,
    amount,
  });
  /** Lập, gửi duyệt rồi duyệt một phiếu. */
  const post = async (input: SaveFinanceVoucherRequest) => {
    const created = await app.createVoucher(accountant, input);
    await app.submit(accountant, created.id);
    return app.approve(approver, created.id);
  };
  const balance = async (id: string) => (await app.account(approver, id)).balance;
  const rejects = async (promise: Promise<unknown>, code: string, message?: RegExp) => {
    const error = await promise.then(
      () => null,
      (e: { code?: string; message?: string }) => e,
    );
    expect(error).not.toBeNull();
    expect(error?.code).toBe(code);
    if (message) expect(error?.message).toMatch(message);
  };

  beforeAll(async () => {
    const url = new URL(process.env.FINANCE_TEST_ADMIN_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString()) as unknown as Pool;
    // Hạ tầng sự kiện (outbox) có sẵn ở mọi DB tenant trước các migration của module; thông báo của Tài chính ghi vào đó.
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/0001-integration.sql'), 'utf8'));
    const directory = resolve(process.cwd(), '../../../migrations/tenant/finance');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort())
      await pool.query(await readFile(resolve(directory, file), 'utf8'));
    app = new FinanceApplication(new TestFinanceDatabase(pool), storage);

    accountA = (
      await app.saveAccount(admin2, null, {
        code: 'VCB-01',
        name: 'Vietcombank chính',
        accountType: 'BANK',
        bankName: 'Vietcombank (VCB)',
        accountNumber: '0011000123456',
        openingBalance: 10_000_000,
        openingDate: '2026-01-01',
        // Tài khoản mới mặc định cho phép âm; các kiểm thử chặn số dư dùng tài khoản tắt hẳn việc này.
        allowNegative: false,
      })
    ).id;
    accountB = (
      await app.saveAccount(admin2, null, {
        code: 'TCB-01',
        name: 'Techcombank',
        accountType: 'BANK',
        bankName: 'Techcombank (TCB)',
        accountNumber: '19031234567890',
        openingDate: '2026-01-01',
        allowNegative: false,
      })
    ).id;
    cash = (await app.saveAccount(admin2, null, { code: 'QUY-TM', name: 'Quỹ tiền mặt', accountType: 'CASH', openingDate: '2026-01-01', allowNegative: false })).id;
    receiptReason = (await app.saveReason(admin2, null, { kind: 'RECEIPT', code: 'THU_HANG', name: 'Thu tiền hàng' })).id;
    paymentReason = (await app.saveReason(admin2, null, { kind: 'PAYMENT', code: 'VPP', name: 'Văn phòng phẩm' })).id;
    const catalogs = await app.catalogs(admin2, false);
    group = catalogs.counterpartyGroups.find((g) => g.code === 'KHACH_HANG')!.id;
  }, 120_000);

  afterAll(async () => {
    if (admin) {
      await dropTestDatabase(admin, pool, databaseName);
      await admin.end();
    } else await pool?.end();
  }, 60_000);

  it('danh mục: nhóm đối tượng mặc định được nạp một lần; tài khoản ngân hàng bắt buộc có số tài khoản; trùng mã bị từ chối', async () => {
    const catalogs = await app.catalogs(admin2, false);
    expect(catalogs.counterpartyGroups.map((g) => g.code)).toEqual(expect.arrayContaining(['KHACH_HANG', 'NHA_CUNG_CAP', 'NHAN_VIEN']));
    const again = await app.catalogs(admin2, false);
    expect(again.counterpartyGroups).toHaveLength(catalogs.counterpartyGroups.length);
    await rejects(app.saveAccount(admin2, null, { code: 'X1', name: 'Thiếu số TK', accountType: 'BANK', bankName: 'ACB' }), 'FINANCE_INVALID', /số tài khoản/);
    await rejects(app.saveAccount(admin2, null, { code: 'VCB-01', name: 'Trùng mã', accountType: 'CASH' }), 'FINANCE_CODE_EXISTS');
    await rejects(app.saveAccount(accountant, null, { code: 'Z', name: 'Không quyền', accountType: 'CASH' }), 'FINANCE_FORBIDDEN');
  });

  it('phiếu thu: mã nháp lúc lập, mã chính thức lúc ghi sổ; chỉ ghi sổ khi được duyệt; người lập không tự duyệt', async () => {
    const period = financePeriodOf(today);
    const created = await app.createVoucher(accountant, receipt());
    expect(created.code).toBe(`NHAP_PT_${period}_0001`);
    expect(created).toMatchObject({ draftCode: `NHAP_PT_${period}_0001`, officialCode: null });
    expect(created).toMatchObject({ status: 'DRAFT', totalAmount: 300_000, kind: 'RECEIPT' });
    expect(created.lines[0].total).toBe(300_000);
    expect(await balance(accountA)).toBe(10_000_000);

    await app.submit(accountant, created.id);
    expect((await app.voucher(accountant, created.id)).status).toBe('PENDING');
    expect(await balance(accountA)).toBe(10_000_000);

    await rejects(app.approve(accountant, created.id), 'FINANCE_FORBIDDEN');
    await rejects(app.approve(outsider, created.id), 'FINANCE_NOT_FOUND');
    const own = await app.createVoucher(maker, receipt({ content: 'Phiếu do người kiêm nhiệm lập' }));
    await app.submit(maker, own.id);
    await rejects(app.approve(maker, own.id), 'FINANCE_FORBIDDEN', /tự duyệt/);
    expect((await app.voucher(maker, own.id)).permissions.canApprove).toBe(false);
    // Tenant bật ngoại lệ thì người lập được tự duyệt.
    await app.saveSettings(admin2, { allowSelfApproval: true });
    expect((await app.voucher(maker, own.id)).permissions.canApprove).toBe(true);
    await app.saveSettings(admin2, { allowSelfApproval: false });
    await app.cancel(maker, session, own.id, 'Chỉ dùng kiểm thử');
    const approved = await app.approve(approver, created.id, 'Đã đối chiếu sao kê');
    expect(approved).toMatchObject({ status: 'APPROVED', posted: true, decidedByName: 'Kế toán trưởng' });
    // Phiếu tự huỷ ở trên không ghi sổ nên không tiêu số chính thức.
    expect(approved).toMatchObject({ code: `PT-${period}-0001`, officialCode: `PT-${period}-0001`, draftCode: `NHAP_PT_${period}_0001` });
    expect(approved.events.map((e) => e.action)).toEqual(['CREATED', 'SUBMITTED', 'APPROVED']);
    expect(await balance(accountA)).toBe(10_300_000);

    // Duyệt lần hai không ghi sổ trùng.
    await rejects(app.approve(approver, created.id), 'FINANCE_VOUCHER_STATE');
    expect(await balance(accountA)).toBe(10_300_000);
  });

  it('gửi duyệt thiếu thông tin trả đủ danh sách lỗi và phiếu vẫn là nháp', async () => {
    const draft = await app.createVoucher(accountant, receipt({ reasonId: null, accountId: null, counterpartyGroupId: null, lines: [] }));
    const error = await app.submit(accountant, draft.id).then(
      () => null,
      (e: { code: string; details: string[] }) => e,
    );
    expect(error?.code).toBe('FINANCE_SUBMIT_INVALID');
    expect(error?.details[0]).toBe('Còn thiếu: Lý do thu, Tài khoản thu, Số tiền (lớn hơn 0).');
    expect((await app.voucher(accountant, draft.id)).status).toBe('DRAFT');
    await app.deleteVoucher(accountant, draft.id);
    await rejects(app.voucher(accountant, draft.id), 'FINANCE_NOT_FOUND');
  });

  it('phiếu chi không được làm âm số dư tài khoản; vẫn chờ duyệt để xử lý sau', async () => {
    const big = await app.createVoucher(accountant, payment(50_000_000));
    await app.submit(accountant, big.id);
    await rejects(app.approve(approver, big.id), 'FINANCE_INSUFFICIENT_BALANCE', /không đủ/);
    expect((await app.voucher(approver, big.id)).status).toBe('PENDING');
    expect(await balance(accountA)).toBe(10_300_000);
    // Số tiền chờ duyệt hiện ở tài khoản để kế toán biết tiền sắp ra.
    expect((await app.account(approver, accountA)).pendingOut).toBe(50_000_000);
    await app.cancel(accountant, session, big.id, 'Nhập sai số tiền');
    expect((await app.account(approver, accountA)).pendingOut).toBe(0);

    const ok = await post(payment(1_300_000));
    expect(ok.status).toBe('APPROVED');
    expect(await balance(accountA)).toBe(9_000_000);
  });

  it('tài khoản cho phép âm (thấu chi) duyệt được phiếu chi vượt số dư', async () => {
    await app.saveAccount(admin2, accountB, {
      code: 'TCB-01',
      name: 'Techcombank',
      accountType: 'BANK',
      bankName: 'Techcombank (TCB)',
      accountNumber: '19031234567890',
      allowNegative: true,
    });
    await post(payment(2_000_000, { accountId: accountB }));
    expect(await balance(accountB)).toBe(-2_000_000);
    await app.saveAccount(admin2, accountB, {
      code: 'TCB-01',
      name: 'Techcombank',
      accountType: 'BANK',
      bankName: 'Techcombank (TCB)',
      accountNumber: '19031234567890',
      allowNegative: false,
    });
  });

  it('lệnh chuyển tiền: ghi hai bút toán đối ứng; nguồn phải khác đích; nguồn phải đủ số dư', async () => {
    const before = { a: await balance(accountA), c: await balance(cash) };
    const done = await post(transfer(1_000_000, accountA, cash));
    expect(done.status).toBe('APPROVED');
    // Ô tìm chung của danh sách khớp cả số tiền chuyển.
    expect((await app.listVouchers(approver, { kind: 'TRANSFER', search: '1.000.000' })).items.map((v) => v.id)).toContain(done.id);
    expect(await balance(accountA)).toBe(before.a! - 1_000_000);
    expect(await balance(cash)).toBe(before.c! + 1_000_000);

    await rejects(app.createVoucher(accountant, transfer(100, accountA, accountA)), 'FINANCE_INVALID', /khác nhau/);
    const noDest = await app.createVoucher(accountant, { ...transfer(100, accountA, cash), destAccountId: null });
    await expect(app.submit(accountant, noDest.id)).rejects.toMatchObject({ code: 'FINANCE_SUBMIT_INVALID' });
    await app.deleteVoucher(accountant, noDest.id);

    const tooBig = await app.createVoucher(accountant, transfer(99_000_000, accountA, cash));
    await app.submit(accountant, tooBig.id);
    await rejects(app.approve(approver, tooBig.id), 'FINANCE_INSUFFICIENT_BALANCE');
    // Huỷ phiếu chưa ghi sổ là xoá hẳn phiếu.
    expect(await app.cancel(approver, session, tooBig.id, 'Không đủ số dư')).toMatchObject({ id: tooBig.id, deleted: true });
    await rejects(app.voucher(approver, tooBig.id), 'FINANCE_NOT_FOUND');
  });

  it('từ chối cần lý do; sửa phiếu bị từ chối gửi duyệt lại ngay (không còn qua nháp)', async () => {
    const created = await app.createVoucher(accountant, receipt({ content: 'Thu lần 2' }));
    await app.submit(accountant, created.id);
    await rejects(app.reject(approver, created.id, ' '), 'FINANCE_INVALID', /lý do/);
    const rejected = await app.reject(approver, created.id, 'Thiếu chứng từ');
    expect(rejected).toMatchObject({ status: 'REJECTED', decisionNote: 'Thiếu chứng từ' });
    // Chỉ còn hai trạng thái hiển thị (bị từ chối là "Nháp"): người duyệt vẫn duyệt ghi sổ thẳng được nếu đủ thông tin.
    expect(rejected.permissions).toMatchObject({ canEdit: false, canApprove: true, canReject: false });
    expect((await app.voucher(accountant, created.id)).permissions).toMatchObject({ canEdit: true, canSubmit: true });

    const edited = await app.updateVoucher(accountant, created.id, receipt({ content: 'Thu lần 2 (đã bổ sung chứng từ)', revision: rejected.revision }));
    expect(edited).toMatchObject({ status: 'PENDING', revision: rejected.revision + 1, decisionNote: null });
    expect(edited.events.map((e) => e.action)).toEqual(['CREATED', 'SUBMITTED', 'REJECTED', 'UPDATED', 'SUBMITTED']);
    // Sửa với phiên bản cũ bị chặn.
    await rejects(app.updateVoucher(accountant, created.id, receipt({ revision: rejected.revision })), 'FINANCE_REVISION_CONFLICT');
    expect((await app.approve(approver, created.id)).status).toBe('APPROVED');
  });

  it('sửa phiếu đang chờ duyệt trực tiếp: vẫn chờ duyệt với dữ liệu mới; thiếu điều kiện gửi duyệt thì báo lỗi và giữ nguyên', async () => {
    const pending = await app.createVoucher(accountant, payment(200_000, { content: 'Chi tạm ứng' }));
    await app.submit(accountant, pending.id);
    expect((await app.voucher(accountant, pending.id)).permissions).toMatchObject({ canEdit: true, canDelete: true, canSubmit: false });

    const edited = await app.updateVoucher(accountant, pending.id, payment(250_000, { content: 'Chi tạm ứng (đã sửa số tiền)', revision: pending.revision }));
    expect(edited).toMatchObject({ status: 'PENDING', totalAmount: 250_000, content: 'Chi tạm ứng (đã sửa số tiền)' });
    expect(await app.approve(approver, edited.id)).toMatchObject({ status: 'APPROVED' });

    // Thiếu điều kiện gửi duyệt (xoá hết dòng chi tiết): báo lỗi đầy đủ, phiếu vẫn PENDING với dữ liệu cũ.
    const pending2 = await app.createVoucher(accountant, payment(300_000, { content: 'Chi khác' }));
    await app.submit(accountant, pending2.id);
    await rejects(
      app.updateVoucher(accountant, pending2.id, payment(300_000, { content: 'Chi khác', lines: [], revision: pending2.revision })),
      'FINANCE_SUBMIT_INVALID',
    );
    expect((await app.voucher(accountant, pending2.id)).status).toBe('PENDING');
    await app.cancel(accountant, session, pending2.id, 'dọn');
  });

  it('xoá phiếu đang chờ duyệt trực tiếp (chưa ghi sổ); không xoá được phiếu đã duyệt hay bị từ chối', async () => {
    const pending = await app.createVoucher(accountant, payment(100_000, { content: 'Chi để xoá' }));
    await app.submit(accountant, pending.id);
    await app.deleteVoucher(accountant, pending.id);
    await rejects(app.voucher(accountant, pending.id), 'FINANCE_NOT_FOUND');

    const rejected = await app.createVoucher(accountant, payment(100_000, { content: 'Chi bị từ chối' }));
    await app.submit(accountant, rejected.id);
    await app.reject(approver, rejected.id, 'Sai nội dung');
    await rejects(app.deleteVoucher(accountant, rejected.id), 'FINANCE_VOUCHER_LOCKED');
    await app.cancel(accountant, session, rejected.id, 'dọn');
  });

  it('quyền xem: người chỉ có quyền lập thấy phiếu của mình, không thấy phiếu người khác và không thấy số dư', async () => {
    const mine = await app.createVoucher(outsider, receipt({ content: 'Phiếu của người ngoài' }));
    const outsiderList = await app.listVouchers(outsider, { kind: 'RECEIPT' });
    expect(outsiderList.items.map((v) => v.id)).toEqual([mine.id]);
    const others = (await app.listVouchers(approver, { kind: 'RECEIPT', status: 'APPROVED' })).items[0];
    await rejects(app.voucher(outsider, others.id), 'FINANCE_NOT_FOUND');
    const accounts = await app.accounts(outsider, false);
    expect(accounts.every((a) => a.balance === null)).toBe(true);
    await rejects(app.accountLedger(outsider, accountA, {}), 'FINANCE_FORBIDDEN');
    await rejects(app.report(outsider, { from: today, to: today }), 'FINANCE_FORBIDDEN');
    // Không phải chủ phiếu thì không sửa/xoá được.
    await rejects(app.deleteVoucher(accountant, mine.id), 'FINANCE_NOT_FOUND');
    const approverList = await app.listVouchers(approver, { kind: 'RECEIPT' });
    expect(approverList.total).toBeGreaterThanOrEqual(3);
    expect(approverList.statusCounts.APPROVED).toBeGreaterThanOrEqual(2);
  });

  it('đảo phiếu đã ghi sổ: bút toán đảo giữ nguyên số liệu; đảo phiếu thu đã tiêu hết tiền bị chặn', async () => {
    const paid = await post(payment(500_000));
    const after = await balance(accountA);
    // Duyệt ghi sổ và đảo phiếu là hai quyền riêng.
    await rejects(app.cancel(accountant, session, paid.id, 'x'), 'FINANCE_FORBIDDEN');
    await rejects(app.cancel(approver, session, paid.id, 'x'), 'FINANCE_FORBIDDEN');
    await rejects(app.reverse(approver, paid.id, 'x'), 'FINANCE_FORBIDDEN');
    await rejects(app.reverse(reverser, paid.id, undefined), 'FINANCE_INVALID', /lý do/);
    await rejects(app.reverse(accountant, paid.id, 'Nhầm'), 'FINANCE_FORBIDDEN');
    const reversed = await app.reverse(reverser, paid.id, 'Chi nhầm đối tượng');
    expect(reversed.status).toBe('CANCELLED');
    expect(reversed.events.at(-1)?.action).toBe('REVERSED');
    expect(await balance(accountA)).toBe(after! + 500_000);
    await rejects(app.reverse(reverser, paid.id, 'lần hai'), 'FINANCE_VOUCHER_STATE');

    // Thu vào quỹ rồi chi hết: đảo phiếu thu sẽ làm âm quỹ nên bị chặn.
    const incoming = await post(receipt({ accountId: cash, lines: [line('Thu mới', 1, 300_000)] }));
    const cashNow = (await balance(cash))!;
    await post(payment(cashNow, { accountId: cash }));
    expect(await balance(cash)).toBe(0);
    await rejects(app.reverse(reverser, incoming.id, 'Đảo thử'), 'FINANCE_INSUFFICIENT_BALANCE');
  });

  it('sổ cái chỉ thêm: không sửa hay xoá được bút toán; sổ tài khoản có số dư sau từng dòng', async () => {
    await expect(pool.query(`UPDATE finance_schema.ledger_entries SET amount = amount + 1`)).rejects.toThrow(/chỉ được thêm/);
    await expect(pool.query(`DELETE FROM finance_schema.ledger_entries`)).rejects.toThrow(/chỉ được thêm/);
    const ledger = await app.accountLedger(approver, accountA, {});
    expect(ledger.openingBalance).toBe(10_000_000);
    const latest = ledger.items[0];
    expect(latest.balanceAfter).toBe(await balance(accountA));
    // Cộng dồn từ đầu kỳ qua mọi dòng ra đúng số dư hiện tại.
    const sum = ledger.items.reduce((total, item) => total + item.amount, ledger.openingBalance);
    expect(sum).toBe(await balance(accountA));
    expect(ledger.items.some((item) => item.isReversal)).toBe(true);
  });

  it('khoá sổ: không duyệt phiếu có ngày hạch toán trong kỳ đã khoá và không duyệt phiếu ngày tương lai', async () => {
    const old = await app.createVoucher(accountant, receipt({ voucherDate: '2026-03-10', postingDate: '2026-03-10', content: 'Thu bổ sung kỳ cũ' }));
    await app.submit(accountant, old.id);
    await rejects(app.saveSettings(admin2, { booksLockedUntil: '2026-03-31' }), 'FINANCE_FORBIDDEN');
    await rejects(app.saveSettings(bookLocker, { booksLockedUntil: '2026-03-31', allowSelfApproval: true }), 'FINANCE_FORBIDDEN');
    await app.saveSettings(bookLocker, { booksLockedUntil: '2026-03-31' });
    await rejects(app.approve(approver, old.id), 'FINANCE_INVALID', /khoá đến ngày 2026-03-31/);
    await rejects(app.saveSettings(accountant, { booksLockedUntil: null }), 'FINANCE_FORBIDDEN');
    await app.saveSettings(bookLocker, { booksLockedUntil: null });
    expect((await app.approve(approver, old.id)).status).toBe('APPROVED');

    const future = await app.createVoucher(accountant, receipt({ postingDate: '2099-01-01', voucherDate: '2099-01-01' }));
    await app.submit(accountant, future.id);
    await rejects(app.approve(approver, future.id), 'FINANCE_INVALID', /tương lai/);
    await app.cancel(accountant, session, future.id);

    // Khoá đến hôm nay: không đảo được phiếu vì bút toán đảo ghi vào hôm nay.
    await app.saveSettings(bookLocker, { booksLockedUntil: today });
    await rejects(app.reverse(reverser, old.id, 'Đảo kỳ khoá'), 'FINANCE_INVALID', /khoá/);
    await app.saveSettings(bookLocker, { booksLockedUntil: null });
  });

  it('mặc định phiếu từ quy trình: chưa cấu hình thì rỗng; lưu đúng loại, kiểm tenant và quyền; id sai bị từ chối; lưu mục khác không đụng', async () => {
    const empty = { expenseReasonId: null, incomeReasonId: null, expenseAccountId: null, incomeAccountId: null };
    expect((await app.settings(admin2)).procedureVoucherDefaults).toEqual(empty);
    const saved = await app.saveSettings(admin2, {
      procedureVoucherDefaults: { expenseReasonId: paymentReason, incomeReasonId: receiptReason, expenseAccountId: cash, incomeAccountId: cash },
    });
    expect(saved.procedureVoucherDefaults).toEqual({ expenseReasonId: paymentReason, incomeReasonId: receiptReason, expenseAccountId: cash, incomeAccountId: cash });
    // Lý do thu không đặt vào ô lý do chi; id lạ và định dạng sai bị từ chối.
    await rejects(app.saveSettings(admin2, { procedureVoucherDefaults: { expenseReasonId: receiptReason } }), 'FINANCE_INVALID');
    await rejects(app.saveSettings(admin2, { procedureVoucherDefaults: { incomeAccountId: '00000000-0000-4000-8000-000000000000' } }), 'FINANCE_INVALID');
    await rejects(app.saveSettings(admin2, { procedureVoucherDefaults: { incomeAccountId: 'khong-phai-uuid' } }), 'FINANCE_INVALID');
    // Cần quyền quản trị cấu hình; người chỉ khoá sổ không đổi được.
    await rejects(app.saveSettings(bookLocker, { procedureVoucherDefaults: empty }), 'FINANCE_FORBIDDEN');
    // Lưu mục khác giữ nguyên; gửi từng phần chỉ đổi ô được gửi; null bỏ chọn.
    await app.saveSettings(admin2, { allowSelfApproval: false });
    expect((await app.settings(admin2)).procedureVoucherDefaults.expenseReasonId).toBe(paymentReason);
    const partial = await app.saveSettings(admin2, { procedureVoucherDefaults: { expenseAccountId: null } });
    expect(partial.procedureVoucherDefaults).toEqual({ expenseReasonId: paymentReason, incomeReasonId: receiptReason, expenseAccountId: null, incomeAccountId: cash });
    await app.saveSettings(admin2, { procedureVoucherDefaults: empty });
    expect((await app.settings(admin2)).procedureVoucherDefaults).toEqual(empty);
  });

  it('cấu hình duyệt tiền có quyền riêng finance.settings.approval; quyền cấu hình cũ đã bao hàm; đổi cấu hình để lại nhật ký trước/sau', async () => {
    const approvalOnly = actor('Người cấu hình duyệt', ['finance.settings.approval']);
    const settingsOnly = actor('Người cấu hình chung', ['finance.settings.manage']);
    // Chỉ quyền duyệt tiền: bật/tắt tự duyệt được, nhưng không đụng cấu hình chung (bắt buộc phân bổ).
    await app.saveSettings(approvalOnly, { allowSelfApproval: true });
    await rejects(app.saveSettings(approvalOnly, { requireAllocation: true }), 'FINANCE_FORBIDDEN');
    // Người chỉ có quyền duyệt cũng không có quyền cấu hình chung và không bật được khi không có quyền duyệt tiền.
    await rejects(app.saveSettings(accountant, { allowSelfApproval: false }), 'FINANCE_FORBIDDEN');
    // Quyền cấu hình cũ bao hàm quyền duyệt tiền nên người đang giữ vẫn làm được (tương thích ngược).
    await app.saveSettings(settingsOnly, { allowSelfApproval: false });
    await app.saveSettings(admin2, { requireAllocation: true });
    await app.saveSettings(admin2, { requireAllocation: false });
    await app.saveApprovalBinding(approvalOnly, 'RECEIPT', { mode: 'DIRECT' });
    await rejects(app.saveApprovalBinding(accountant, 'RECEIPT', { mode: 'DIRECT' }), 'FINANCE_FORBIDDEN');
    await expect(app.approvalBindings(settingsOnly)).resolves.toBeDefined();
    const log = (await pool.query(`SELECT scope, subject, before_data, after_data, actor_id FROM finance_schema.config_log WHERE tenant_id=$1 AND scope='settings' ORDER BY created_at, id`, [tenantId])).rows;
    expect(log.map((r) => r.after_data)).toEqual(expect.arrayContaining([{ allowSelfApproval: true }, { allowSelfApproval: false }, { requireAllocation: true }]));
    const first = log.find((r) => r.actor_id === approvalOnly.userId);
    expect(first.before_data).toEqual({ allowSelfApproval: false });
    expect(first.after_data).toEqual({ allowSelfApproval: true });
    // Lưu lại đúng giá trị cũ không sinh dòng nhật ký thừa.
    const count = log.length;
    await app.saveSettings(admin2, { requireAllocation: false });
    const again = (await pool.query(`SELECT count(*)::int AS n FROM finance_schema.config_log WHERE tenant_id=$1 AND scope='settings'`, [tenantId])).rows[0];
    expect(again.n).toBe(count);
  });

  it('tài khoản đã có bút toán vẫn đổi được số dư đầu kỳ (đồng bộ tay từ MISA); không đổi được ngày bắt đầu sử dụng hay loại tài khoản; không ngừng dùng khi còn phiếu chờ duyệt', async () => {
    const before = await app.account(admin2, accountA);
    const opening = before.openingBalance as number;
    // Số dư đầu kỳ đổi được dù đã có bút toán: số dư hiện tại dịch chuyển đúng bằng phần chênh lệch.
    const changed = await app.saveAccount(admin2, accountA, {
      code: 'VCB-01',
      name: 'Vietcombank chính',
      accountType: 'BANK',
      bankName: 'Vietcombank (VCB)',
      accountNumber: '0011000123456',
      openingBalance: opening + 500_000,
    });
    expect(changed.openingBalance).toBe(opening + 500_000);
    expect(await balance(accountA)).toBe((before.balance as number) + 500_000);
    // Trả lại đúng số cũ để không ảnh hưởng các kiểm tra khác dùng accountA về sau.
    await app.saveAccount(admin2, accountA, { code: 'VCB-01', name: 'Vietcombank chính', accountType: 'BANK', bankName: 'Vietcombank (VCB)', accountNumber: '0011000123456', openingBalance: opening });
    expect(await balance(accountA)).toBe(before.balance);
    // Mỗi lần đổi số dư đầu kỳ để lại nhật ký giá trị cũ và mới (chỉ ghi trường đã đổi).
    const accountLog = (await pool.query(`SELECT before_data, after_data FROM finance_schema.config_log WHERE tenant_id=$1 AND scope='account' ORDER BY created_at, id`, [tenantId])).rows;
    expect(accountLog.slice(-2).map((r) => [r.before_data, r.after_data])).toEqual([
      [{ openingBalance: opening }, { openingBalance: opening + 500_000 }],
      [{ openingBalance: opening + 500_000 }, { openingBalance: opening }],
    ]);

    await rejects(
      app.saveAccount(admin2, accountA, { code: 'VCB-01', name: 'Vietcombank chính', accountType: 'BANK', bankName: 'Vietcombank (VCB)', accountNumber: '0011000123456', openingDate: '2026-02-01' }),
      'FINANCE_ACCOUNT_HAS_LEDGER',
    );
    await rejects(
      app.saveAccount(admin2, accountA, { code: 'VCB-01', name: 'Vietcombank chính', accountType: 'CASH', accountNumber: '0011000123456' }),
      'FINANCE_ACCOUNT_HAS_LEDGER',
    );

    const pending = await app.createVoucher(accountant, receipt({ accountId: accountB }));
    await app.submit(accountant, pending.id);
    await rejects(
      app.saveAccount(admin2, accountB, { code: 'TCB-01', name: 'Techcombank', accountType: 'BANK', bankName: 'Techcombank (TCB)', accountNumber: '19031234567890', isActive: false }),
      'FINANCE_ACCOUNT_IN_USE',
    );
    await app.cancel(approver, session, pending.id, 'Dọn dẹp');
  });

  it('báo cáo tính từ sổ cái: thu chi trừ phần đã đảo, chuyển tiền nội bộ không tính, biến động tài khoản khớp số dư', async () => {
    const report = await app.report(approver, { from: '2026-01-01', to: today });
    const receipts = report.cashflow.reduce((s, p) => s + p.receipts, 0);
    const payments = report.cashflow.reduce((s, p) => s + p.payments, 0);
    expect(report.totals.receipts).toBe(receipts);
    expect(report.totals.payments).toBe(payments);
    expect(report.totals.net).toBe(report.totals.receipts - report.totals.payments);
    expect(report.paymentsByReason.reduce((s, r) => s + r.amount, 0)).toBe(report.totals.payments);
    expect(report.receiptsByReason.reduce((s, r) => s + r.amount, 0)).toBe(report.totals.receipts);
    expect(report.totals.transferCount).toBeGreaterThanOrEqual(1);
    // Mỗi tài khoản: số dư cuối trong báo cáo bằng số dư hiện tại (báo cáo đến hôm nay).
    for (const movement of report.accounts) expect(movement.closingBalance).toBe(await balance(movement.accountId));
    // Khoảng ngày trước mọi phát sinh: số dư đầu = số dư đầu kỳ, không có thu chi.
    const empty = await app.report(approver, { from: '2026-01-02', to: '2026-01-05' });
    expect(empty.totals).toMatchObject({ receipts: 0, payments: 0 });
    expect(empty.accounts.find((a) => a.accountId === accountA)).toMatchObject({ openingBalance: 10_000_000, closingBalance: 10_000_000 });
    await expect(app.report(approver, { from: today, to: '2000-01-01' })).rejects.toMatchObject({ code: 'FINANCE_INVALID' });
  });

  it('báo cáo thu chi dạng sổ: dư đầu kỳ + phát sinh = tồn quỹ, cắt trang không lệch số, chuyển tiền chỉ hiện khi chọn tài khoản', async () => {
    const all = await app.ledgerReport(approver, { from: '2026-01-01', to: today, limit: 1000 });
    const report = await app.report(approver, { from: '2026-01-01', to: today });
    expect(all.items.length).toBe(all.total);
    expect(all.items.some((r) => r.voucherKind === 'TRANSFER')).toBe(false);
    expect(all.totalReceipts).toBe(report.totals.receipts);
    expect(all.totalPayments).toBe(report.totals.payments);
    expect(all.closingBalance).toBe(all.openingBalance + all.totalReceipts - all.totalPayments);
    // Tồn quỹ chạy: mỗi dòng bằng dòng trước cộng thu trừ chi; dòng cuối là tồn quỹ cuối kỳ.
    let running = all.openingBalance;
    for (const row of all.items) {
      running += row.receipt - row.payment;
      expect(row.balanceAfter).toBe(running);
    }
    expect(running).toBe(all.closingBalance);
    // Cắt trang: các trang nối lại thành đúng danh sách đầy đủ, tồn quỹ không đổi.
    const first = await app.ledgerReport(approver, { from: '2026-01-01', to: today, limit: 2 });
    const second = await app.ledgerReport(approver, { from: '2026-01-01', to: today, limit: 2, offset: 2 });
    expect([...first.items, ...second.items]).toEqual(all.items.slice(0, first.items.length + second.items.length));
    expect(first.openingBalance).toBe(all.openingBalance);
    // Chọn tài khoản: thấy cả chuyển tiền, tồn quỹ cuối bằng số dư tài khoản.
    const one = await app.ledgerReport(approver, { from: '2026-01-01', to: today, accountId: accountA, limit: 1000 });
    expect(one.items.every((r) => r.accountId === accountA)).toBe(true);
    expect(one.closingBalance).toBe(await balance(accountA));
    // Chọn nhiều tài khoản: chỉ dòng của các tài khoản đó, tồn quỹ cuối bằng tổng số dư của chúng.
    const two = await app.ledgerReport(approver, { from: '2026-01-01', to: today, accountIds: [accountA, accountB], limit: 1000 });
    expect(two.items.every((r) => r.accountId === accountA || r.accountId === accountB)).toBe(true);
    expect(two.closingBalance).toBe(Number(await balance(accountA)) + Number(await balance(accountB)));
    const twoSummary = await app.report(approver, { from: '2026-01-01', to: today, accountIds: [accountA, accountB] });
    expect(twoSummary.accounts.map((a) => a.accountId).sort()).toEqual([accountA, accountB].sort());
    await expect(app.ledgerReport(approver, { from: today, to: today, accountIds: ['khong-phai-ma'] })).rejects.toMatchObject({ code: 'FINANCE_INVALID' });
    // Kỳ trước mọi phát sinh: không có dòng, dư đầu kỳ là số dư đầu kỳ tài khoản.
    const empty = await app.ledgerReport(approver, { from: '2026-01-02', to: '2026-01-05', accountId: accountA });
    expect(empty).toMatchObject({ total: 0, items: [], openingBalance: 10_000_000, closingBalance: 10_000_000 });
    await expect(app.ledgerReport(approver, { from: today, to: '2000-01-01' })).rejects.toMatchObject({ code: 'FINANCE_INVALID' });
    await rejects(app.ledgerReport(outsider, { from: today, to: today }), 'FINANCE_FORBIDDEN');
  });

  it('danh sách tài khoản khớp với phiếu: số phiếu theo loại, tiền thu, tiền chi và tổng tiền', async () => {
    const accounts = await app.accounts(approver, false);
    for (const account of accounts) {
      // Tổng tiền = số dư đầu kỳ + tiền thu - tiền chi, và là đúng số dư ghi sổ.
      expect((account.openingBalance as number) + (account.totalReceipts ?? 0) - (account.totalPayments ?? 0)).toBe(account.balance);
      // Số phiếu theo loại bằng số phiếu đã duyệt của đúng tài khoản đó trong danh sách phiếu.
      for (const [kind, count] of [
        ['RECEIPT', account.receiptCount],
        ['PAYMENT', account.paymentCount],
        ['TRANSFER', account.transferCount],
      ] as const) {
        const listed = await app.listVouchers(approver, { kind, status: 'APPROVED', accountId: account.id });
        expect(count).toBe(listed.total);
      }
    }
    const a = accounts.find((account) => account.id === accountA)!;
    // 3 phiếu thu 300.000; phiếu chi 1.300.000 + 250.000 (chi tạm ứng đã sửa) + 500.000 (đã đảo nên trừ khỏi Tiền chi); chuyển 1.000.000 ra quỹ.
    expect(a).toMatchObject({ receiptCount: 3, paymentCount: 2, transferCount: 1, totalReceipts: 900_000, totalPayments: 2_550_000, balance: 8_350_000 });
    // Chuyển tiền đến tính vào Tiền thu của tài khoản đích.
    const c = accounts.find((account) => account.id === cash)!;
    expect(c.transferCount).toBe(1);
    expect(c.totalReceipts).toBeGreaterThanOrEqual(1_000_000);
    // Người chỉ có quyền lập phiếu không thấy số liệu tài khoản.
    const limited = (await app.accounts(outsider, false))[0];
    expect(limited).toMatchObject({ receiptCount: null, totalReceipts: null, totalPayments: null });
  });

  it('báo cáo thu chi: phiếu đã huỷ (đảo sổ) biến mất khỏi sổ và phân tích; tìm chung theo mã phiếu và nội dung, cắt trang vẫn đúng tồn quỹ', async () => {
    const before = await app.ledgerReport(approver, { from: '2026-01-01', to: today, limit: 1000 });
    const beforeSummary = await app.report(approver, { from: '2026-01-01', to: today });
    const keep = await post(receipt({ accountId: accountA, content: 'Thu giữ lại BCTC', lines: [line('Thu', 1, 111_000)] }));
    const gone = await post(receipt({ accountId: accountA, content: 'Thu sẽ huỷ BCTC', lines: [line('Thu', 1, 222_000)] }));
    await app.reverse(reverser, gone.id, 'Lập nhầm');
    const after = await app.ledgerReport(approver, { from: '2026-01-01', to: today, limit: 1000 });
    expect(after.items.some((r) => r.voucherId === gone.id)).toBe(false);
    expect(after.items.some((r) => r.voucherId === keep.id)).toBe(true);
    expect(after.total).toBe(before.total + 1);
    expect(after.totalReceipts).toBe(before.totalReceipts + 111_000);
    // Phiếu huỷ không còn trong số phiếu của báo cáo phân tích; tiền thu chỉ tăng đúng phiếu giữ lại.
    const afterSummary = await app.report(approver, { from: '2026-01-01', to: today });
    expect(afterSummary.totals.receiptCount).toBe(beforeSummary.totals.receiptCount + 1);
    expect(afterSummary.totals.receipts).toBe(beforeSummary.totals.receipts + 111_000);
    // Tìm chung: theo mã phiếu hoặc nội dung, không phân biệt hoa thường; tổng chỉ cộng các dòng khớp, tồn quỹ giữ nguyên.
    const byContent = await app.ledgerReport(approver, { from: '2026-01-01', to: today, search: 'giữ lại bctc' });
    expect(byContent.items.map((r) => r.voucherId)).toEqual([keep.id]);
    expect(byContent).toMatchObject({ total: 1, totalReceipts: 111_000, totalPayments: 0, closingBalance: after.closingBalance, openingBalance: after.openingBalance });
    expect(byContent.items[0].balanceAfter).toBe(after.items.find((r) => r.voucherId === keep.id)?.balanceAfter);
    const byCode = await app.ledgerReport(approver, { from: '2026-01-01', to: today, search: keep.code });
    expect(byCode.items.map((r) => r.voucherId)).toEqual([keep.id]);
    expect((await app.ledgerReport(approver, { from: '2026-01-01', to: today, search: 'huỷ bctc' })).total).toBe(0);
    // Ký tự đặc biệt của LIKE được hiểu theo nghĩa đen.
    expect((await app.ledgerReport(approver, { from: '2026-01-01', to: today, search: '%' })).total).toBe(0);
    // Danh sách phiếu thu cũng tìm chung theo số tiền (có hoặc không dấu phân cách).
    for (const term of ['111.000', '111000', '111,000'])
      expect((await app.listVouchers(approver, { kind: 'RECEIPT', search: term })).items.map((v) => v.id)).toContain(keep.id);
    expect((await app.listVouchers(approver, { kind: 'RECEIPT', search: '111001' })).items.map((v) => v.id)).not.toContain(keep.id);
    // Cùng một ô tìm kiếm còn khớp số tiền (có hoặc không dấu phân cách hàng nghìn).
    for (const term of ['111.000', '111000', '111,000']) {
      const byAmount = await app.ledgerReport(approver, { from: '2026-01-01', to: today, search: term });
      expect(byAmount.items.map((r) => r.voucherId)).toContain(keep.id);
      expect(byAmount.items.some((r) => r.voucherId === gone.id)).toBe(false);
    }
  });

  it('phiếu đã duyệt: người có quyền Tài chính liên kết / đổi dự án (có lịch sử, sổ cái không đổi); chỉ người đã duyệt mới sửa nội dung, diễn giải', async () => {
    const created = await app.createVoucher(accountant, receipt({ content: 'Thu tiền sai nội dung', lines: [line('Diễn giải sai', 1, 500_000)] }));
    await app.submit(accountant, created.id);
    const posted = await app.approve(approver, created.id);
    const balanceBefore = await balance(accountA);
    expect(posted.allocation).toBeNull();

    // Cờ nút: người duyệt thấy cả hai; kế toán chỉ có quyền lập thì không thấy nút nào; người có quyền đảo (không phải người duyệt) chỉ thấy liên kết.
    const seenByApprover = await app.voucher(approver, created.id);
    expect(seenByApprover.permissions).toMatchObject({ canLinkProject: true, canEditApproved: true });
    expect((await app.voucher(accountant, created.id)).permissions).toMatchObject({ canLinkProject: false, canEditApproved: false });
    const other = actor('Kế toán trưởng khác', [...APPROVE_ALL]);
    expect((await app.voucher(other, created.id)).permissions).toMatchObject({ canLinkProject: true, canEditApproved: false });

    // Sửa sau duyệt: chỉ người đã duyệt; người khác (kể cả có quyền duyệt) bị chặn.
    await rejects(app.editApprovedVoucher(other, created.id, { content: 'Thu tiền đúng' }), 'FINANCE_FORBIDDEN');
    await rejects(app.editApprovedVoucher(approver, created.id, {}), 'FINANCE_INVALID', /Không có gì thay đổi/);
    await rejects(app.editApprovedVoucher(approver, created.id, { content: '   ' }), 'FINANCE_INVALID');
    const lineId = seenByApprover.lines[0].id as string;
    const edited = await app.editApprovedVoucher(approver, created.id, {
      content: 'Thu tiền đúng nội dung',
      lines: [{ id: lineId, description: 'Diễn giải đúng' }],
      note: 'Nhập nhầm',
      revision: seenByApprover.revision,
    });
    expect(edited).toMatchObject({ content: 'Thu tiền đúng nội dung', status: 'APPROVED', totalAmount: 500_000 });
    expect(edited.lines[0].description).toBe('Diễn giải đúng');
    expect(edited.revision).toBe(seenByApprover.revision + 1);
    const log = edited.events.at(-1);
    expect(log?.action).toBe('UPDATED');
    expect(log?.actorId).toBe(approver.userId);
    expect(log?.note).toContain('Thu tiền sai nội dung');
    expect(log?.note).toContain('Diễn giải đúng');
    expect(log?.note).toContain('Nhập nhầm');
    // Bản cũ (revision cũ) bị chặn.
    await rejects(app.editApprovedVoucher(approver, created.id, { content: 'X', revision: seenByApprover.revision }), 'FINANCE_REVISION_CONFLICT');
    // Số tiền, sổ cái không đổi.
    expect(await balance(accountA)).toBe(balanceBefore);

    // Liên kết dự án (nơi gọi đã tra Workspace): người có quyền Tài chính; ghi lịch sử, đổi sang dự án khác cũng được.
    const link = (projectId: string, code: string, name: string) => ({
      allocation: { type: 'PROJECT' as const, projectId, projectCode: code, projectName: name, workItemId: null, workItemCode: null, workItemTitle: null },
      relatedProjects: [],
    });
    const p1 = randomUUID();
    const p2 = randomUUID();
    const rev = edited.revision;
    await linkProjectAfterApproval(pool, tenantId, other, created.id, link(p1, 'DA001', 'Dự án một'), rev, 'Gắn dự án');
    const linked = await app.voucher(approver, created.id);
    expect(linked.allocation).toMatchObject({ projectId: p1, projectCode: 'DA001' });
    expect(linked.events.at(-1)?.note).toContain('chưa có → DA001 - Dự án một');
    expect(linked.events.at(-1)?.actorId).toBe(other.userId);
    await rejects(linkProjectAfterApproval(pool, tenantId, other, created.id, link(p1, 'DA001', 'Dự án một'), undefined, undefined), 'FINANCE_INVALID', /đã liên kết/);
    await linkProjectAfterApproval(pool, tenantId, other, created.id, link(p2, 'DA002', 'Dự án hai'), undefined, undefined);
    const moved = await app.voucher(approver, created.id);
    expect(moved.allocation).toMatchObject({ projectId: p2 });
    expect(moved.events.at(-1)?.note).toContain('DA001 - Dự án một → DA002 - Dự án hai');
    expect(moved.revision).toBe(rev + 2);
    expect(await balance(accountA)).toBe(balanceBefore);

    // Phiếu chưa duyệt không dùng được hai chức năng này.
    const draft = await app.createVoucher(accountant, receipt({ lines: [line('Nháp', 1, 100_000)] }));
    await rejects(linkProjectAfterApproval(pool, tenantId, other, draft.id, link(p1, 'DA001', 'Dự án một'), undefined, undefined), 'FINANCE_VOUCHER_STATE');
    await rejects(app.editApprovedVoucher(approver, draft.id, { content: 'Sửa nháp' }), 'FINANCE_VOUCHER_STATE');
  });

  it('đính kèm chứng từ: tải lên bằng URL ký sẵn, phải xác nhận mới hiện trên phiếu; sai định dạng/kích thước bị chặn', async () => {
    const voucher = await app.createVoucher(accountant, receipt({ content: 'Phiếu có chứng từ' }));
    const ok = { fileName: 'hoa-don-001.pdf', contentType: 'application/pdf', sizeBytes: 120_000 };

    await rejects(app.createAttachment(accountant, voucher.id, { fileName: 'virus.exe', contentType: 'application/pdf', sizeBytes: 10 }), 'FINANCE_INVALID');
    await rejects(app.createAttachment(accountant, voucher.id, { ...ok, contentType: 'image/png' }), 'FINANCE_INVALID'); // nội dung khai báo không khớp đuôi tệp
    await rejects(app.createAttachment(accountant, voucher.id, { ...ok, sizeBytes: 11 * 1024 * 1024 }), 'FINANCE_INVALID');
    await rejects(app.createAttachment(accountant, voucher.id, { ...ok, sizeBytes: 0 }), 'FINANCE_INVALID');
    await rejects(app.createAttachment(accountant, voucher.id, { ...ok, fileName: '   ' }), 'FINANCE_INVALID');

    const created = await app.createAttachment(accountant, voucher.id, ok);
    expect(created.uploadUrl).toContain(`tenants/${tenantId}/finance/${voucher.id}/${created.id}.pdf`);
    // Chưa xác nhận: chưa hiện trên phiếu và chưa tải xuống được.
    expect((await app.voucher(accountant, voucher.id)).attachments).toEqual([]);
    await rejects(app.downloadAttachment(accountant, voucher.id, created.id), 'FINANCE_NOT_FOUND');
    // Chưa tải lên kho thì không xác nhận được.
    await rejects(app.completeAttachment(accountant, voucher.id, created.id), 'FINANCE_ATTACHMENT_NOT_UPLOADED');
    // Tải lên sai kích thước.
    storage.upload(created.uploadUrl, 999, 'application/pdf');
    await rejects(app.completeAttachment(accountant, voucher.id, created.id), 'FINANCE_ATTACHMENT_MISMATCH');
    storage.upload(created.uploadUrl, 120_000, 'application/pdf');
    const done = await app.completeAttachment(accountant, voucher.id, created.id);
    expect(done).toMatchObject({ id: created.id, fileName: 'hoa-don-001.pdf', sizeBytes: 120_000, uploadedByName: 'Kế toán viên' });
    expect((await app.completeAttachment(accountant, voucher.id, created.id)).id).toBe(created.id); // xác nhận lặp không lỗi

    const withFile = await app.voucher(accountant, voucher.id);
    expect(withFile.attachments.map((a) => a.fileName)).toEqual(['hoa-don-001.pdf']);
    const download = await app.downloadAttachment(approver, voucher.id, created.id);
    expect(download.fileName).toBe('hoa-don-001.pdf');
    expect(download.url).toContain(created.id);
    // Người không xem được phiếu không tải được và không biết tệp có tồn tại.
    await rejects(app.downloadAttachment(outsider, voucher.id, created.id), 'FINANCE_NOT_FOUND');
  });

  it('chỉ người lập thêm/gỡ tệp và chỉ khi phiếu còn sửa được; gỡ là xoá mềm', async () => {
    const voucher = await app.createVoucher(accountant, receipt({ content: 'Phiếu gỡ tệp' }));
    const created = await app.createAttachment(accountant, voucher.id, { fileName: 'a.png', contentType: 'image/png', sizeBytes: 50 });
    storage.upload(created.uploadUrl, 50, 'image/png');
    await app.completeAttachment(accountant, voucher.id, created.id);

    await rejects(app.createAttachment(approver, voucher.id, { fileName: 'b.png', contentType: 'image/png', sizeBytes: 5 }), 'FINANCE_NOT_FOUND'); // không phải người lập
    await rejects(app.removeAttachment(approver, voucher.id, created.id), 'FINANCE_NOT_FOUND');

    await app.removeAttachment(accountant, voucher.id, created.id);
    expect((await app.voucher(accountant, voucher.id)).attachments).toEqual([]);
    await rejects(app.removeAttachment(accountant, voucher.id, created.id), 'FINANCE_NOT_FOUND');
    const kept = (await pool.query(`SELECT deleted_at, deleted_by FROM finance_schema.voucher_attachments WHERE id=$1`, [created.id])).rows[0];
    expect(kept.deleted_at).not.toBeNull();
    expect(kept.deleted_by).toBe(accountant.userId);

    // Đã gửi duyệt thì không thêm/gỡ tệp nữa.
    await app.submit(accountant, voucher.id);
    await rejects(app.createAttachment(accountant, voucher.id, { fileName: 'c.png', contentType: 'image/png', sizeBytes: 5 }), 'FINANCE_VOUCHER_LOCKED');
    await app.cancel(accountant, session, voucher.id, 'dọn');
  });

  it('mỗi phiếu đính kèm tối đa 20 tệp', async () => {
    const voucher = await app.createVoucher(accountant, receipt({ content: 'Phiếu nhiều tệp' }));
    for (let i = 0; i < 20; i += 1) await app.createAttachment(accountant, voucher.id, { fileName: `f${i}.pdf`, contentType: 'application/pdf', sizeBytes: 10 });
    await rejects(app.createAttachment(accountant, voucher.id, { fileName: 'f21.pdf', contentType: 'application/pdf', sizeBytes: 10 }), 'FINANCE_INVALID');
  });

  it('ảnh dán vào ghi chú: chỉ nhận ảnh, giới hạn riêng 10 ảnh, không tính vào trần đính kèm và không hiện trong danh sách đính kèm', async () => {
    const voucher = await app.createVoucher(accountant, receipt({ content: 'Phiếu có ảnh ghi chú' }));
    await rejects(
      app.createAttachment(accountant, voucher.id, { fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10, purpose: 'NOTE_IMAGE' }),
      'FINANCE_INVALID',
    );
    const created = await app.createAttachment(accountant, voucher.id, { fileName: 'a.png', contentType: 'image/png', sizeBytes: 50, purpose: 'NOTE_IMAGE' });
    storage.upload(created.uploadUrl, 50, 'image/png');
    await app.completeAttachment(accountant, voucher.id, created.id);
    expect((await app.voucher(accountant, voucher.id)).attachments).toEqual([]);
    // Vẫn còn đủ 20 suất cho đính kèm chứng từ thật vì đếm riêng theo purpose.
    for (let i = 0; i < 20; i += 1) await app.createAttachment(accountant, voucher.id, { fileName: `f${i}.pdf`, contentType: 'application/pdf', sizeBytes: 10 });
    await rejects(app.createAttachment(accountant, voucher.id, { fileName: 'f21.pdf', contentType: 'application/pdf', sizeBytes: 10 }), 'FINANCE_INVALID');
    for (let i = 0; i < 9; i += 1) await app.createAttachment(accountant, voucher.id, { fileName: `n${i}.png`, contentType: 'image/png', sizeBytes: 10, purpose: 'NOTE_IMAGE' });
    await rejects(
      app.createAttachment(accountant, voucher.id, { fileName: 'n-vuot.png', contentType: 'image/png', sizeBytes: 10, purpose: 'NOTE_IMAGE' }),
      'FINANCE_INVALID',
    );
  });

  it('thông báo: gửi duyệt trực tiếp báo người có quyền duyệt; kết quả báo người lập; huỷ phiếu của chính mình không tự báo mình', async () => {
    const outbox = async (code: string, type?: string) =>
      (
        await pool.query(
          `SELECT event_type, payload->'payload' AS p FROM integration_schema.outbox_events
            WHERE payload->'payload'->>'voucherCode' = $1 ${type ? 'AND event_type = $2' : ''} ORDER BY occurred_at, id`,
          type ? [code, type] : [code],
        )
      ).rows as { event_type: string; p: Record<string, unknown> }[];

    const draft = await app.createVoucher(accountant, payment(750_000, { content: 'Mua bàn ghế' }));
    expect(await outbox(draft.code)).toEqual([]); // lưu nháp chưa báo ai
    await app.submit(accountant, draft.id);

    const [requested] = await outbox(draft.code, 'finance.approval.requested');
    expect(requested.p).toMatchObject({
      voucherId: draft.id,
      voucherKind: 'PAYMENT',
      // Quyền duyệt đúng loại phiếu chi, kèm quyền quản trị Tài chính; không liệt kê người nhận cụ thể.
      approvalPermissions: ['finance.payment.approve', 'finance.manage'],
      actorUserId: accountant.userId,
      deepLink: `/modules/finance/payments/${draft.id}`,
    });
    expect(String(requested.p['summary'])).toContain(`Phiếu chi ${draft.code} (750.000 đ) do Kế toán viên lập`);
    expect(String(requested.p['summary'])).toContain('Mua bàn ghế');

    // Ghi sổ đổi mã hiển thị sang mã chính thức; thông báo kết quả mang mã chính thức.
    const posted = await app.approve(approver, draft.id, 'Đã đối chiếu');
    expect(posted.code).not.toBe(draft.code);
    const [approved] = await outbox(posted.code, 'finance.voucher.status-changed');
    expect(approved.p).toMatchObject({ status: 'APPROVED', requesterUserId: accountant.userId, actorUserId: approver.userId, title: 'Phiếu đã được duyệt' });
    expect(String(approved.p['summary'])).toContain('Kế toán trưởng đã duyệt và ghi sổ phiếu');
    expect(String(approved.p['summary'])).toContain('Ghi chú: Đã đối chiếu');

    await app.reverse(reverser, draft.id, 'Chi nhầm');
    const reversed = (await outbox(posted.code, 'finance.voucher.status-changed')).at(-1);
    expect(reversed?.p).toMatchObject({ status: 'REVERSED', requesterUserId: accountant.userId });

    // Từ chối: người lập nhận kèm lý do.
    const second = await app.createVoucher(accountant, payment(1_000, { content: 'Chi lặt vặt' }));
    await app.submit(accountant, second.id);
    await app.reject(approver, second.id, 'Thiếu hoá đơn');
    const rejected = (await outbox(second.code, 'finance.voucher.status-changed')).at(-1);
    expect(rejected?.p).toMatchObject({ status: 'REJECTED', title: 'Phiếu bị từ chối', requesterUserId: accountant.userId });
    expect(String(rejected?.p['summary'])).toContain('Ghi chú: Thiếu hoá đơn');

    // Người lập tự huỷ phiếu của mình: sự kiện vẫn ghi nhưng actor trùng người nhận nên chính sách loại ra (xem catalog spec).
    const third = await app.createVoucher(accountant, payment(2_000));
    await app.submit(accountant, third.id);
    await app.cancel(accountant, session, third.id, 'Nhập nhầm');
    const cancelled = (await outbox(third.code, 'finance.voucher.status-changed')).at(-1);
    expect(cancelled?.p).toMatchObject({ status: 'CANCELLED', requesterUserId: accountant.userId, actorUserId: accountant.userId });
  });

  it('lệnh chuyển tiền gửi duyệt báo người có quyền duyệt chuyển tiền', async () => {
    const transferVoucher = await app.createVoucher(accountant, transfer(5_000, accountA, cash));
    await app.submit(accountant, transferVoucher.id);
    const rows = (
      await pool.query(`SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE event_type='finance.approval.requested' AND payload->'payload'->>'voucherId'=$1`, [transferVoucher.id])
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].p.approvalPermissions).toEqual(['finance.transfer.approve', 'finance.manage']);
    await app.cancel(accountant, session, transferVoucher.id, 'dọn');
  });

  it('theo dõi theo tháng: lọc đúng biên đầu/cuối tháng, tổng số phiếu và tổng tiền theo trạng thái trong kỳ', async () => {
    // Phiếu thu ở các ngày biên của tháng 5/2026 và các tháng lân cận (đã ghi sổ hoặc còn chờ duyệt).
    const make = async (date: string, amount: number, approve: boolean) => {
      const created = await app.createVoucher(accountant, receipt({ voucherDate: date, postingDate: date, content: `Thu ${date}`, lines: [line('Hàng', 1, amount)] }));
      await app.submit(accountant, created.id);
      if (approve) await app.approve(approver, created.id);
      return created;
    };
    await make('2026-04-30', 1_000, true); // tháng trước, sát biên
    await make('2026-05-01', 2_000, true); // ngày đầu tháng
    await make('2026-05-15', 3_000, false); // giữa tháng, chờ duyệt
    await make('2026-05-31', 4_000, true); // ngày cuối tháng
    await make('2026-06-01', 5_000, true); // tháng sau, sát biên

    const may = await app.listVouchers(approver, { kind: 'RECEIPT', from: '2026-05-01', to: '2026-05-31', pageSize: 100 });
    expect(may.items.map((v) => v.voucherDate).sort()).toEqual(['2026-05-01', '2026-05-15', '2026-05-31']);
    expect(may.statusCounts).toMatchObject({ APPROVED: 2, PENDING: 1, DRAFT: 0 });
    expect(may.statusAmounts).toMatchObject({ APPROVED: 6_000, PENDING: 3_000 });
    expect(may.approvedTotal).toBe(6_000);
    expect(may.total).toBe(3);

    // Tab trạng thái trong tháng: chỉ phiếu chờ duyệt, số tiền không lẫn tháng khác.
    const pendingMay = await app.listVouchers(approver, { kind: 'RECEIPT', from: '2026-05-01', to: '2026-05-31', status: 'PENDING' });
    expect(pendingMay.items.map((v) => v.voucherDate)).toEqual(['2026-05-15']);
    expect(pendingMay.total).toBe(1);
    // Số đếm các tab vẫn theo cả tháng dù đang chọn một trạng thái.
    expect(pendingMay.statusCounts.APPROVED).toBe(2);

    // Tháng không có phiếu: rỗng, tổng bằng 0.
    const empty = await app.listVouchers(approver, { kind: 'RECEIPT', from: '2025-01-01', to: '2025-01-31' });
    expect(empty).toMatchObject({ total: 0, approvedTotal: 0, items: [] });
    expect(Object.values(empty.statusAmounts).every((amount) => amount === 0)).toBe(true);

    // Tất cả thời gian: gồm cả các tháng khác.
    const all = await app.listVouchers(approver, { kind: 'RECEIPT', pageSize: 100 });
    expect(all.items.filter((v) => v.content.startsWith('Thu 2026-')).length).toBeGreaterThanOrEqual(5);
    // Người chỉ lập phiếu chỉ thấy phiếu của mình trong kỳ.
    await expect(app.listVouchers(outsider, { kind: 'RECEIPT', from: '2026-05-01', to: '2026-05-31' })).resolves.toMatchObject({ total: 0 });
  });

  it('trang tổng quan: phiếu chờ duyệt chỉ tính loại mình duyệt và không tính phiếu của chính mình', async () => {
    // Người chỉ có quyền duyệt không lập được phiếu.
    await rejects(app.createVoucher(approver, receipt({ content: 'Phiếu do người duyệt lập' })), 'FINANCE_FORBIDDEN');
    const waiting = await app.createVoucher(accountant, payment(10_000, { content: 'Chờ duyệt' }));
    await app.submit(accountant, waiting.id);
    const dash = await app.dashboard(approver);
    expect(dash.pendingApprovalCount).toBeGreaterThanOrEqual(1);
    expect(dash.accounts.length).toBe(3);
    expect(dash.totalBalance).toBe(dash.accounts.reduce((s, a) => s + (a.balance ?? 0), 0));
    const accountantDash = await app.dashboard(accountant);
    expect(accountantDash.accounts).toEqual([]);
    expect(accountantDash.pendingApprovalCount).toBe(0);
    expect(accountantDash.myDraftCount).toBeGreaterThanOrEqual(0);
  });

  it('mã chính thức: cấp lúc ghi sổ theo kỳ của ngày hạch toán, liền mạch khi ghi sổ lỗi; mã nháp giữ nguyên khi đổi ngày', async () => {
    const fund = (
      await app.saveAccount(admin2, null, { code: 'QUY-MA', name: 'Quỹ kiểm thử mã', accountType: 'CASH', openingBalance: 100_000, openingDate: '2026-01-01', allowNegative: false })
    ).id;
    const period = financePeriodOf(today);
    const sequence = (code: string) => Number(code.split('-')[2]);

    const first = await post(payment(1_000, { accountId: fund, content: 'Mã thứ nhất' }));
    expect(first.code).toMatch(new RegExp(`^PC-${period}-\\d{4}$`));
    expect(first.officialCode).toBe(first.code);
    expect(first.draftCode).toMatch(new RegExp(`^NHAP_PC_${period}_\\d{4}$`));

    // Ghi sổ lỗi (không đủ số dư) không tiêu số chính thức và phiếu vẫn mang mã nháp.
    const failing = await app.createVoucher(accountant, payment(5_000_000, { accountId: fund, content: 'Vượt số dư' }));
    await app.submit(accountant, failing.id);
    await rejects(app.approve(approver, failing.id), 'FINANCE_INSUFFICIENT_BALANCE');
    expect(await app.voucher(approver, failing.id)).toMatchObject({ code: failing.code, officialCode: null });
    await app.cancel(accountant, session, failing.id, 'Nhập sai');

    const second = await post(payment(1_000, { accountId: fund, content: 'Mã thứ hai' }));
    expect(sequence(second.code)).toBe(sequence(first.code) + 1);
    expect(await app.listVouchers(approver, { kind: 'PAYMENT', search: second.draftCode ?? '' })).toMatchObject({ items: [{ id: second.id }] });
    expect(await app.listVouchers(approver, { kind: 'PAYMENT', search: second.code })).toMatchObject({ items: [{ id: second.id }] });

    // Ngày hạch toán thuộc tháng trước: số lấy theo kỳ tháng trước. Mã nháp giữ nguyên khi sửa ngày.
    const [year, month] = today.split('-').map(Number);
    const lastMonth = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
    const draft = await app.createVoucher(accountant, payment(1_000, { accountId: fund, content: 'Phiếu tháng trước' }));
    const moved = await app.updateVoucher(accountant, draft.id, payment(1_000, { accountId: fund, content: 'Phiếu tháng trước', postingDate: lastMonth, voucherDate: lastMonth }));
    expect(moved.code).toBe(draft.code);
    await app.submit(accountant, draft.id);
    const old = await app.approve(approver, draft.id);
    expect(old.code).toMatch(new RegExp(`^PC-${financePeriodOf(lastMonth)}-\\d{4}$`));
    expect(old.draftCode).toBe(draft.code);
  });

  it('tài khoản mới mặc định cho phép âm: duyệt được phiếu chi vượt số dư thay vì bị chặn', async () => {
    const fund = (await app.saveAccount(admin2, null, { code: 'QUY-AM', name: 'Quỹ cho phép âm', accountType: 'CASH', openingDate: '2026-01-01' })).id;
    expect((await app.account(approver, fund)).allowNegative).toBe(true);
    const paid = await post(payment(700_000, { accountId: fund, content: 'Chi vượt số dư' }));
    expect(paid.status).toBe('APPROVED');
    expect(await balance(fund)).toBe(-700_000);
  });

  it('người nộp/nhận tiền, số tài khoản, ngân hàng: chữ tự do, có thể để trống, kể cả phiếu chi chuyển khoản', async () => {
    const plain = await app.createVoucher(accountant, payment(10_000, { counterpartyName: null, counterpartyAccountNo: null, counterpartyBank: null }));
    expect(plain).toMatchObject({ counterpartyName: null, counterpartyAccountNo: null, counterpartyBank: null });
    expect(plain.missingFields).toEqual([]);
    await app.submit(accountant, plain.id);
    const filled = await app.createVoucher(
      accountant,
      payment(20_000, { counterpartyName: 'Nguyễn Văn A', counterpartyAccountNo: '0123 456 789', counterpartyBank: 'Ngân hàng tự gõ' }),
    );
    expect(filled).toMatchObject({ counterpartyName: 'Nguyễn Văn A', counterpartyAccountNo: '0123 456 789', counterpartyBank: 'Ngân hàng tự gõ' });
    const edited = await app.updateVoucher(accountant, filled.id, {
      ...payment(20_000, { counterpartyName: 'Trần Thị B', counterpartyAccountNo: null, counterpartyBank: null }),
      revision: filled.revision,
    });
    expect(edited).toMatchObject({ counterpartyName: 'Trần Thị B', counterpartyAccountNo: null, counterpartyBank: null });
    // Phiếu chi chuyển khoản không có số tài khoản, ngân hàng người nhận vẫn không bị chặn duyệt.
    expect((await app.voucher(approver, filled.id)).permissions.approveBlockedReason).toBeNull();
    expect((await app.listVouchers(approver, { kind: 'PAYMENT', search: 'Trần Thị B' })).items.map((v) => v.id)).toEqual([filled.id]);
    await app.cancel(accountant, session, plain.id, 'Dọn kiểm thử');
    await app.deleteVoucher(accountant, filled.id);
  });

  it('hai trạng thái: người duyệt "Duyệt ghi sổ" thẳng phiếu nháp đủ thông tin; thiếu thông tin thì báo trước lý do và chặn', async () => {
    const before = await balance(accountA);
    const draft = await app.createVoucher(accountant, receipt({ content: 'Thu nháp duyệt thẳng', lines: [line('E', 1, 40_000)] }));
    expect(draft.status).toBe('DRAFT');
    const seen = await app.voucher(approver, draft.id);
    expect(seen.permissions).toMatchObject({ canApprove: true, approveBlockedReason: null });
    const posted = await app.approve(approver, draft.id);
    expect(posted).toMatchObject({ status: 'APPROVED', approvalMode: 'DIRECT', posted: true });
    expect(posted.code).toMatch(/^PT-/);
    expect(await balance(accountA)).toBe((before ?? 0) + 40_000);

    const incomplete = await app.createVoucher(accountant, receipt({ content: 'Thu thiếu tài khoản', accountId: null }));
    const blocked = await app.voucher(approver, incomplete.id);
    expect(blocked.permissions.canApprove).toBe(false);
    expect(blocked.permissions.approveBlockedReason).toBe('Chưa đủ thông tin để duyệt ghi sổ. Còn thiếu: Tài khoản thu.');
    expect(blocked.missingFields).toEqual(['account']);
    await expect(app.approve(approver, incomplete.id)).rejects.toMatchObject({ code: 'FINANCE_SUBMIT_INVALID' });
    // Người lập (không có quyền duyệt) không thấy lý do duyệt.
    expect((await app.voucher(accountant, incomplete.id)).permissions.approveBlockedReason).toBeNull();
    // Phiếu của chính mình khi tenant không cho tự duyệt: báo lý do tự duyệt.
    const mine = await app.createVoucher(maker, receipt({ content: 'Tự lập nháp' }));
    expect((await app.voucher(maker, mine.id)).permissions.approveBlockedReason).toMatch(/tự duyệt/);
    await app.cancel(accountant, session, incomplete.id);
    await app.cancel(maker, session, mine.id);
  });

  it.each(['RECEIPT', 'PAYMENT', 'TRANSFER'] as const)('xoá %s cần quyền đúng loại phiếu', async (kind) => {
    const draft = await app.createVoucher(accountant, { kind, voucherDate: today, postingDate: today, content: 'Kiểm quyền xoá' });
    const creator = { ...accountant, permissions: [...CREATE_ALL, 'finance.manage'] };
    const key = 'finance.' + kind.toLowerCase() + '.delete';
    expect((await app.voucher(creator, draft.id)).permissions).toMatchObject({ canEdit: true, canCancel: false, canDelete: false });
    await rejects(app.deleteVoucher(creator, draft.id), 'FINANCE_FORBIDDEN');
    await rejects(app.cancel(creator, session, draft.id), 'FINANCE_FORBIDDEN');
    const deleter = { ...creator, permissions: [...CREATE_ALL, key] };
    await app.deleteVoucher(deleter, draft.id);
    await rejects(app.voucher(creator, draft.id), 'FINANCE_NOT_FOUND');
  });

  it('Huỷ: phiếu chưa ghi sổ bị xoá hẳn (dấu vết ở sự kiện status-changed); phiếu đã ghi sổ được đảo bút toán rồi ẩn khỏi danh sách', async () => {
    const draft = await app.createVoucher(accountant, payment(7_000, { content: 'Chi để huỷ' }));
    await app.submit(accountant, draft.id);
    expect(await app.cancel(accountant, session, draft.id)).toEqual({ id: draft.id, code: draft.code, deleted: true });
    await rejects(app.voucher(approver, draft.id), 'FINANCE_NOT_FOUND');
    expect((await pool.query(`SELECT 1 FROM finance_schema.vouchers WHERE id=$1`, [draft.id])).rows).toHaveLength(0);
    const trace = (
      await pool.query(
        `SELECT payload->'payload' AS p FROM integration_schema.outbox_events WHERE event_type='finance.voucher.status-changed' AND payload->'payload'->>'voucherId'=$1`,
        [draft.id],
      )
    ).rows as { p: Record<string, unknown> }[];
    expect(trace.at(-1)?.p).toMatchObject({ status: 'CANCELLED', actorUserId: accountant.userId });
    expect(String(trace.at(-1)?.p['summary'])).toContain('đã xoá phiếu');

    const before = await balance(accountA);
    const paid = await post(payment(9_000, { content: 'Chi rồi huỷ' }));
    expect(await balance(accountA)).toBe((before ?? 0) - 9_000);
    const result = await app.cancel(reverser, session, paid.id);
    expect(result).toMatchObject({ id: paid.id, deleted: false });
    expect(await balance(accountA)).toBe(before);
    // Sổ cái chỉ thêm: còn bút toán gốc và bút toán đảo; phiếu ẩn khỏi danh sách, không tính vào số đếm theo trạng thái.
    expect((await pool.query(`SELECT count(*)::int AS n FROM finance_schema.ledger_entries WHERE voucher_id=$1`, [paid.id])).rows[0].n).toBe(2);
    const list = await app.listVouchers(approver, { kind: 'PAYMENT', search: 'Chi rồi huỷ' });
    expect(list.items).toEqual([]);
    expect(list.statusCounts.CANCELLED).toBe(0);
    expect((await app.listVouchers(approver, { kind: 'PAYMENT', status: 'CANCELLED' })).items).toEqual([]);
    expect((await app.voucher(approver, paid.id)).status).toBe('CANCELLED'); // vẫn mở được từ sổ tài khoản
    await rejects(app.cancel(approver, session, paid.id), 'FINANCE_VOUCHER_STATE');
  });

  it('lọc "Nháp" gồm cả phiếu chờ duyệt và bị từ chối', async () => {
    const pending = await app.createVoucher(accountant, payment(3_000, { content: 'Lọc nháp chờ' }));
    await app.submit(accountant, pending.id);
    const rejected = await app.createVoucher(accountant, payment(3_000, { content: 'Lọc nháp từ chối' }));
    await app.submit(accountant, rejected.id);
    await app.reject(approver, rejected.id, 'Sai');
    const draft = await app.createVoucher(accountant, payment(3_000, { content: 'Lọc nháp thật' }));
    const drafts = await app.listVouchers(approver, { kind: 'PAYMENT', status: 'DRAFT', search: 'Lọc nháp' });
    expect(drafts.items.map((v) => v.id).sort()).toEqual([pending.id, rejected.id, draft.id].sort());
    expect(drafts.total).toBe(3);
    for (const id of [pending.id, rejected.id, draft.id]) await app.cancel(accountant, session, id);
  });

  it('duyệt hàng loạt: duyệt được phiếu nào thì ghi sổ phiếu đó, phiếu không duyệt được trả về kèm lý do', async () => {
    const before = await balance(accountA);
    const a = await app.createVoucher(accountant, receipt({ content: 'Thu loạt 1', lines: [line('A', 1, 100_000)] }));
    const b = await app.createVoucher(accountant, receipt({ content: 'Thu loạt 2', lines: [line('B', 1, 200_000)] }));
    await app.submit(accountant, a.id);
    await app.submit(accountant, b.id);
    // Phiếu do chính người duyệt lập: không được tự duyệt; phiếu nháp thiếu tài khoản: chưa đủ điều kiện duyệt ghi sổ.
    const own = await app.createVoucher(maker, receipt({ content: 'Tự lập', lines: [line('C', 1, 5_000)] }));
    await app.submit(maker, own.id);
    const draft = await app.createVoucher(accountant, receipt({ content: 'Còn nháp', accountId: null, lines: [line('D', 1, 5_000)] }));
    // Phiếu nháp đủ thông tin cũng duyệt thẳng được (người nộp tiền và đối tượng thu không bắt buộc); phiếu nháp thiếu lý do thì
    // bị bỏ qua kèm danh sách trường thiếu.
    const ready = await app.createVoucher(accountant, receipt({ content: 'Nháp đủ thông tin', counterpartyName: null, counterpartyGroupId: null, lines: [line('E', 1, 50_000)] }));
    const noPayer = await app.createVoucher(accountant, receipt({ content: 'Thiếu lý do', reasonId: null, lines: [line('F', 1, 7_000)] }));

    const result = await app.bulkApprove(maker, { ids: [a.id, b.id, own.id, draft.id, ready.id, noPayer.id] });
    expect(result.approved.map((r) => r.id)).toEqual([a.id, b.id, ready.id]);
    expect(result.approved.every((r) => /^PT-/.test(r.code))).toBe(true);
    expect(result.failed).toEqual([
      { id: own.id, code: own.code, reason: 'FORBIDDEN', message: expect.stringMatching(/tự duyệt/) },
      { id: draft.id, code: draft.code, reason: 'INCOMPLETE', message: 'Còn thiếu: Tài khoản thu.' },
      { id: noPayer.id, code: noPayer.code, reason: 'INCOMPLETE', message: 'Còn thiếu: Lý do thu.' },
    ]);
    expect(await balance(accountA)).toBe(before! + 350_000);
    expect((await app.voucher(approver, a.id)).status).toBe('APPROVED');
    expect((await app.voucher(approver, noPayer.id)).status).toBe('DRAFT');
    // Danh sách báo trước trường thiếu của từng phiếu (giao diện không cho chọn phiếu đó để duyệt hàng loạt).
    const listed = await app.listVouchers(approver, { kind: 'RECEIPT', search: 'Thiếu lý do' });
    expect(listed.items.map((v) => v.missingFields)).toEqual([['reason']]);

    // Không có quyền duyệt: không ghi sổ phiếu nào, không lộ mã phiếu không xem được.
    const denied = await app.bulkApprove(outsider, { ids: [own.id] });
    expect(denied.approved).toEqual([]);
    expect(denied.failed[0]).toMatchObject({ code: null, reason: 'FORBIDDEN' });
    expect(denied.failed[0].message).toMatch(/không tìm thấy|không có quyền/i);
    await rejects(app.bulkApprove(maker, { ids: [] }), 'FINANCE_INVALID');
    await rejects(app.bulkApprove(maker, { ids: ['khong-phai-uuid'] }), 'FINANCE_INVALID');
    await app.cancel(maker, session, own.id, 'Dọn kiểm thử');
    await app.deleteVoucher(accountant, draft.id);
    await app.deleteVoucher(accountant, noPayer.id);
  });

  it('sắp xếp danh sách theo cột ở máy chủ: đúng thứ tự trên mọi trang, mã cột lạ bị từ chối', async () => {
    const tag = 'Sắp xếp kiểm thử';
    const made = [];
    for (const [name, amount] of [['Bình', 30_000], ['An', 10_000], ['Cường', 20_000]] as const)
      made.push(await app.createVoucher(accountant, receipt({ content: `${tag} ${name}`, counterpartyName: name, lines: [line(name, 1, amount)] })));
    const ids = (query: Partial<Parameters<typeof app.listVouchers>[1]>) =>
      app.listVouchers(approver, { kind: 'RECEIPT', search: tag, ...query }).then((r) => r.items.map((v) => v.counterpartyName));
    expect(await ids({ sort: 'amount', direction: 'asc' })).toEqual(['An', 'Cường', 'Bình']);
    expect(await ids({ sort: 'amount', direction: 'desc' })).toEqual(['Bình', 'Cường', 'An']);
    expect(await ids({ sort: 'person', direction: 'asc', pageSize: 10 })).toEqual(['An', 'Bình', 'Cường']);
    expect(await ids({ sort: 'created-by', direction: 'asc' })).toHaveLength(3);
    for (const key of ['code', 'voucher-date', 'content', 'reason', 'account', 'counterparty', 'allocation', 'status'] as const)
      expect(await ids({ sort: key, direction: 'desc' })).toHaveLength(3);
    await rejects(app.listVouchers(approver, { kind: 'RECEIPT', sort: 'v.id; --' as never }), 'FINANCE_INVALID', /sắp xếp/);
    for (const voucher of made) await app.deleteVoucher(accountant, voucher.id);
  });

  it('phiếu chi có thể trùng: cùng hoá đơn của một bên bán, hoặc cùng người nhận và số tiền trong 7 ngày; chỉ nêu phiếu người xem thấy được', async () => {
    const invoice = (invoiceNo: string, taxCode: string | null, amount = 1_000) => ({ invoices: [{ invoiceNo, invoiceDate: '2026-03-01', taxCode, amount }] });
    const create = (name: string, amount: number, over: Partial<SaveFinanceVoucherRequest> = {}, by = accountant) =>
      app.createVoucher(by, payment(amount, { voucherDate: '2026-03-10', counterpartyName: name, ...over }));
    const codes = async (viewer: FinanceActor, id: string) => ((await app.voucher(viewer, id)).duplicates ?? []).map((d) => d.code).sort();

    const a = await create('Bên bán X', 1_001, invoice('0001234', '0101'));
    const same = await create('Bên bán X (chi nhánh)', 1_002, invoice('1234', '0101'));
    await create('Bên bán Y', 1_003, invoice('0001234', '0202'));
    const noTaxCode = await create('Không ghi mã số thuế', 1_004, invoice('0001234', null));
    await create('Không ghi mã số thuế, khác tiền', 1_005, invoice('0001234', null, 9_000));
    expect(await codes(accountant, a.id)).toEqual([same.code, noTaxCode.code].sort());
    expect((await app.voucher(accountant, a.id)).duplicates).toContainEqual({ id: same.id, code: same.code, voucherDate: '2026-03-10', invoiceNo: '1234' });

    const b = await create('Nguyễn Văn Nhận', 2_000);
    const near = await create(' nguyễn văn nhận', 2_000, { voucherDate: '2026-03-15' });
    await create('Nguyễn Văn Nhận', 2_000, { voucherDate: '2026-03-20' });
    await create('Nguyễn Văn Nhận', 2_100);
    const rejected = await create('Nguyễn Văn Nhận', 2_000);
    await app.submit(accountant, rejected.id);
    await app.reject(approver, rejected.id, 'Trùng');
    const list = await app.listVouchers(approver, { kind: 'PAYMENT', search: b.code });
    expect(list.items.map((v) => v.duplicates)).toEqual([[{ id: near.id, code: near.code, voucherDate: '2026-03-15', invoiceNo: null }]]);

    // Người chỉ lập phiếu không biết mã phiếu của người khác.
    const own = await create('Nguyễn Văn Nhận', 2_000, {}, maker);
    expect(await codes(approver, own.id)).toEqual([b.code, near.code].sort());
    expect(await codes({ ...maker, permissions: CREATE_ALL }, own.id)).toEqual([]);
    expect((await app.listVouchers({ ...maker, permissions: CREATE_ALL }, { kind: 'PAYMENT', search: own.code })).items[0].duplicates).toBeUndefined();
  });

  it('cột hiển thị danh sách phiếu: mỗi người một bộ riêng theo loại phiếu, xoá thì về mặc định', async () => {
    expect(await app.listColumns(accountant, 'PAYMENT')).toEqual({ listKey: 'PAYMENT', columns: null });
    await app.saveListColumns(accountant, 'PAYMENT', ['code', 'project', 'amount', 'amount']);
    await app.saveListColumns(approver, 'PAYMENT', ['code', 'date', 'content', 'reason', 'account', 'amount', 'status']);
    expect((await app.listColumns(accountant, 'PAYMENT')).columns).toEqual(['code', 'project', 'amount']);
    expect((await app.listColumns(approver, 'PAYMENT')).columns).toHaveLength(7);
    // Loại phiếu khác giữ cấu hình riêng.
    expect((await app.listColumns(accountant, 'RECEIPT')).columns).toBeNull();
    await app.saveListColumns(accountant, 'PAYMENT', null);
    expect((await app.listColumns(accountant, 'PAYMENT')).columns).toBeNull();
    await rejects(app.saveListColumns(accountant, 'PAYMENT', ['Có dấu cách']), 'FINANCE_INVALID');
    await rejects(app.saveListColumns(accountant, 'PAYMENT', 'code'), 'FINANCE_INVALID');
    await rejects(app.listColumns(accountant, 'KHAC'), 'FINANCE_INVALID');
  });
});
