import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type { FinanceStepVoucherRequestedPayload, SaveFinanceVoucherRequest } from '@enterprise-platform/contracts-finance';
import type { Pool } from 'pg';
import { FinanceApplication } from './application/finance.application.js';
import type { FinanceActor } from './domain/finance.access.js';
import { FakeFinanceStorage, TestFinanceDatabase, dropTestDatabase } from './finance-test-support.js';
import { todayVn } from './infrastructure/finance.database.js';
import { isFinanceProcedureEvent, receiveFinanceProcedureEvent } from './infrastructure/procedure-events.js';
import { listProjectVouchers } from './infrastructure/vouchers.store.js';

const integration = process.env.FINANCE_TEST_ADMIN_URL ? describe : describe.skip;

const PE = 'http://pe.test/api/procedure';
const WS = 'http://ws.test/api/workspace';

integration('Tài chính: phiếu tạo từ bước Tài chính của quy trình (PostgreSQL, Procedure/Workspace giả lập)', () => {
  const databaseName = 'finance_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const today = todayVn();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: Pool;
  let app: FinanceApplication;
  const originalFetch = global.fetch;

  const actor = (name: string, permissions: string[]): FinanceActor => ({ tenantId, userId: randomUUID(), displayName: name, permissions });
  const requester = actor('Người đề nghị', ['finance.payment.create']);
  const cashierA = actor('Kế toán A', ['finance.payment.approve', 'finance.payment.reverse', 'finance.payment.delete', 'finance.voucher.source.process', 'finance.voucher.source.take_over']);
  const cashierB = actor('Kế toán B', ['finance.payment.approve', 'finance.voucher.source.process', 'finance.voucher.source.take_over']);
  const outsider = actor('Kế toán ngoài bước', ['finance.payment.approve', 'finance.payment.delete', 'finance.voucher.source.process']);
  const viewer = actor('Người xem', ['finance.read']);
  const manager = actor('Quản trị tài chính', ['finance.manage']);

  // ---- Procedure / Workspace giả lập ----
  const pe = { available: true, allowed: new Set<string>(), stale: false, calls: 0, unpost: { allowed: true, reason: undefined as string | undefined }, unpostCalls: 0 };
  const ws = { available: true };
  const PROJECT = { id: randomUUID(), code: 'DA001', name: 'Dự án A', status: 'active' };
  const WORK_ITEM = { id: randomUUID(), code: 'CV-7', title: 'Mua vật tư', status: 'in_progress', project: { id: PROJECT.id } };

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(PE)) {
      if (!pe.available) throw new Error('connect ECONNREFUSED');
      const canAct = /^\/v1\/internal\/instances\/([^/]+)\/steps\/([^/]+)\/can-act$/.exec(url.slice(PE.length));
      if (canAct && init?.method === 'POST') {
        pe.calls += 1;
        const body = JSON.parse(String(init.body)) as { userId: string };
        if (pe.stale) return json({ allowed: false, reason: 'Bước Tài chính không còn ở lượt xử lý.' });
        return json(pe.allowed.has(body.userId) ? { allowed: true } : { allowed: false, notAssigned: true, reason: 'Bạn không giữ vai R của bước này.' });
      }
      if (/^\/v1\/internal\/instances\/[^/]+\/steps\/[^/]+\/unpost-check\?activation=\d+$/.test(url.slice(PE.length)) && (!init?.method || init.method === 'GET')) {
        pe.unpostCalls += 1;
        return json(pe.unpost.allowed ? { allowed: true } : { allowed: false, reason: pe.unpost.reason });
      }
      return json({}, 404);
    }
    if (url.startsWith(WS)) {
      if (!ws.available) throw new Error('connect ECONNREFUSED');
      const path = url.slice(WS.length);
      if (path === `/v1/internal/projects/${PROJECT.id}`) return json(PROJECT);
      if (path === `/v1/internal/work-items/${WORK_ITEM.id}`) return json(WORK_ITEM);
      return json({}, 404);
    }
    return originalFetch(input as string, init);
  });

  const requested = (over: Partial<FinanceStepVoucherRequestedPayload> = {}, values: Partial<FinanceStepVoucherRequestedPayload['values']> = {}) => {
    const payload: FinanceStepVoucherRequestedPayload = {
      instanceId: randomUUID(),
      instanceCode: `PR-${Math.floor(Math.random() * 10_000)}`,
      instanceTitle: 'Đề nghị thanh toán',
      definitionId: randomUUID(),
      definitionName: 'Đề nghị thanh toán',
      stepInstanceId: randomUUID(),
      stepName: 'Chi tiền',
      activation: 1,
      voucherKind: 'PAYMENT',
      values: {
        amount: 2_500_000,
        content: 'Thanh toán tiền in ấn',
        counterpartyName: 'Công ty In Nhanh',
        counterpartyAccountNo: '0123456789',
        counterpartyBank: 'VCB',
        voucherDate: null,
        ...values,
      },
      initiatedBy: requester.userId,
      initiatedByName: requester.displayName,
      assigneeIds: [cashierA.userId],
      assigneeSubjects: [],
      assigneeLabel: 'Kế toán thanh toán',
      requestedAt: new Date().toISOString(),
      ...over,
    };
    return payload;
  };
  const event = (payload: FinanceStepVoucherRequestedPayload, over: Partial<IntegrationEventEnvelope> = {}): IntegrationEventEnvelope => ({
    id: randomUUID(),
    type: 'procedure.step.finance_voucher_requested',
    version: 1,
    occurredAt: new Date().toISOString(),
    tenantId,
    source: 'procedure-engine',
    correlationId: payload.instanceId,
    payload,
    ...over,
  });
  const voucherIdOf = async (instanceId: string) =>
    String((await pool.query(`SELECT voucher_id FROM finance_schema.voucher_sources WHERE instance_id=$1`, [instanceId])).rows[0]?.voucher_id);
  const outbox = async (voucherId: string) =>
    (
      await pool.query(`SELECT event_type, payload FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type LIKE 'finance.voucher.%' ORDER BY occurred_at, id`, [
        voucherId,
      ])
    ).rows.filter((row) => ['finance.voucher.linked', 'finance.voucher.posted', 'finance.voucher.returned', 'finance.voucher.unposted'].includes(row.event_type)) as {
      event_type: string;
      payload: { payload: Record<string, unknown> };
    }[];
  const rejects = async (promise: Promise<unknown>, code: string) => {
    const error = await promise.then(() => null, (e: { code?: string }) => e);
    expect(error?.code).toBe(code);
  };

  let accountId: string;
  let reasonId: string;
  let groupId: string;
  /** Kế toán nhập phần kế toán; nội dung và số tiền gửi lại đúng như hồ sơ (form gửi lại toàn bộ phiếu). */
  const accountantInput = (over: Partial<SaveFinanceVoucherRequest> = {}): SaveFinanceVoucherRequest => ({
    kind: 'PAYMENT',
    voucherDate: today,
    postingDate: today,
    content: 'Thanh toán tiền in ấn',
    reasonId,
    accountId,
    counterpartyGroupId: groupId,
    counterpartyName: 'Công ty In Nhanh',
    counterpartyAccountNo: '0123456789',
    counterpartyBank: 'VCB',
    lines: [{ description: 'Thanh toán tiền in ấn', quantity: 1, unitAmount: 2_500_000, total: 0 }],
    ...over,
  });

  beforeAll(async () => {
    process.env['PROCEDURE_API_URL'] = PE;
    process.env['WORKSPACE_API_URL'] = WS;
    process.env['INTERNAL_SERVICE_TOKEN'] = 'test-token';
    global.fetch = fakeFetch as unknown as typeof fetch;
    const url = new URL(process.env['FINANCE_TEST_ADMIN_URL'] as string);
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Only local disposable PostgreSQL is allowed');
    admin = createPostgresPool(url.toString());
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = '/' + databaseName;
    pool = createPostgresPool(url.toString()) as unknown as Pool;
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/0001-integration.sql'), 'utf8'));
    const directory = resolve(process.cwd(), '../../../migrations/tenant/finance');
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) await pool.query(await readFile(resolve(directory, file), 'utf8'));
    app = new FinanceApplication(new TestFinanceDatabase(pool), new FakeFinanceStorage());

    accountId = (
      await app.saveAccount(manager, null, { code: 'VCB', name: 'Vietcombank', accountType: 'BANK', bankName: 'VCB', accountNumber: '0011', openingBalance: 100_000_000, openingDate: '2026-01-01' })
    ).id;
    reasonId = (await app.saveReason(manager, null, { kind: 'PAYMENT', code: 'TT', name: 'Thanh toán nhà cung cấp' })).id;
    groupId = (await app.catalogs(manager, false)).counterpartyGroups[0].id;
  }, 120_000);

  afterAll(async () => {
    global.fetch = originalFetch;
    if (admin) {
      await dropTestDatabase(admin, pool, databaseName);
      await admin.end();
    } else await pool?.end();
  }, 60_000);

  beforeEach(() => {
    pe.available = true;
    pe.allowed = new Set([cashierA.userId, cashierB.userId]);
    pe.unpost = { allowed: true, reason: undefined };
    ws.available = true;
  });

  it('capabilities nội bộ cho Procedure lúc công bố', async () => {
    // Không biết tenant: chỉ loại phiếu. DB test đã áp mọi migration (gồm pha 2) nên báo tách phiếu theo dự án.
    expect(await app.integrationCapabilities()).toEqual({ voucherKinds: ['PAYMENT', 'RECEIPT'] });
    expect(await app.integrationCapabilities(tenantId)).toEqual({ voucherKinds: ['PAYMENT', 'RECEIPT'], splitByProject: true });
  });

  it('nhận yêu cầu: tạo đúng một phiếu nháp INHERITED, khoá trường lấy từ hồ sơ, báo linked; giao lặp không sinh phiếu thứ hai', async () => {
    const payload = requested({ projectId: PROJECT.id });
    const first = event(payload);
    expect(isFinanceProcedureEvent(first)).toBe(true);
    expect(await receiveFinanceProcedureEvent(pool, tenantId, first)).toBe('created');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, first)).toBe('ignored'); // cùng mã sự kiện
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(payload))).toBe('relinked'); // cùng lần kích hoạt
    expect(Number((await pool.query(`SELECT count(*) FROM finance_schema.voucher_sources WHERE instance_id=$1`, [payload.instanceId])).rows[0].count)).toBe(1);

    const id = await voucherIdOf(payload.instanceId);
    const voucher = await app.voucher(cashierA, id);
    expect(voucher).toMatchObject({
      status: 'DRAFT',
      approvalMode: 'INHERITED',
      code: expect.stringMatching(/^NHAP_PC_\d{4}_\d{4}$/),
      totalAmount: 2_500_000,
      content: 'Thanh toán tiền in ấn',
      createdBy: requester.userId,
      sourceCode: payload.instanceCode,
      allocation: { type: 'PROJECT', projectId: PROJECT.id, projectCode: 'DA001' },
    });
    expect(voucher.lines).toHaveLength(1);
    expect(voucher.source).toMatchObject({
      instanceCode: payload.instanceCode,
      status: 'OPEN',
      activation: 1,
      assigneeLabel: 'Kế toán thanh toán',
      canAct: true,
      lockedFields: expect.arrayContaining(['amount', 'content', 'counterpartyName', 'allocation']),
    });
    expect(voucher.permissions).toMatchObject({ canEdit: false, canSubmit: false, canApprove: false, canDelete: false, canReverse: false });
    expect(voucher.permissions.sourced).toEqual({ canEditSourced: true, canPost: true, canReturnSource: true, canTakeOver: false, canRetryReversal: false });

    const sent = await outbox(id);
    expect(sent.map((row) => row.event_type)).toEqual(['finance.voucher.linked', 'finance.voucher.linked']);
    expect(sent[0].payload.payload).toMatchObject({ instanceId: payload.instanceId, stepInstanceId: payload.stepInstanceId, activation: 1, voucherId: id, status: 'DRAFT', amount: 2_500_000 });
  });

  it('hạch toán theo công việc của hồ sơ; Workspace không trả lời thì vẫn tạo phiếu, để trống hạch toán cho kế toán chọn', async () => {
    const byWorkItem = requested({ workItemId: WORK_ITEM.id });
    await receiveFinanceProcedureEvent(pool, tenantId, event(byWorkItem));
    expect((await app.voucher(cashierA, await voucherIdOf(byWorkItem.instanceId))).allocation).toMatchObject({
      type: 'PROJECT',
      projectId: PROJECT.id,
      workItemId: null,
      workItemCode: null,
    });

    ws.available = false;
    const offline = requested({ projectId: PROJECT.id });
    await receiveFinanceProcedureEvent(pool, tenantId, event(offline));
    const voucher = await app.voucher(cashierA, await voucherIdOf(offline.instanceId));
    expect(voucher.allocation).toBeNull();
    expect(voucher.source?.lockedFields).not.toContain('allocation');
    expect(voucher.source?.requestedProjectId).toBe(PROJECT.id);
    expect(voucher.events.some((e) => e.note?.includes('Chưa xác nhận được dự án'))).toBe(true);

    const none = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(none));
    expect((await app.voucher(cashierA, await voucherIdOf(none.instanceId))).allocation).toBeNull();
  });

  it('người đề nghị và thao tác thường không đụng được phiếu có nguồn; đảo trực tiếp bị chặn', async () => {
    const payload = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    const own = await app.voucher(requester, id);
    expect(own.source?.canAct).toBeNull(); // không có quyền ghi sổ: không hỏi Procedure
    expect(own.permissions.sourced.canPost).toBe(false);
    await rejects(app.submit(requester, id), 'FINANCE_SOURCE_MANAGED');
    await rejects(app.deleteVoucher(requester, id), 'FINANCE_SOURCE_MANAGED');
    await rejects(app.cancel(requester, {}, id, 'x'), 'FINANCE_FORBIDDEN'); // Huỷ phiếu có nguồn: chỉ kế toán được giao bước
    await rejects(app.updateVoucher(requester, id, accountantInput()), 'FINANCE_FORBIDDEN');
    await rejects(app.approve(cashierA, id), 'FINANCE_VOUCHER_STATE');
    // Người tạo phiếu từ quy trình là người khởi tạo hồ sơ; phiếu nháp báo trước phần kế toán còn thiếu.
    const seen = await app.voucher(cashierA, id);
    expect(seen).toMatchObject({ createdBy: requester.userId, createdByName: requester.displayName });
    expect(seen.missingFields).toEqual(['reason', 'account']);
    // Duyệt hàng loạt đi đường ghi sổ của phiếu có nguồn: phiếu còn thiếu thông tin bị bỏ qua kèm danh sách trường thiếu.
    const bulk = await app.bulkApprove(cashierA, { ids: [id] });
    expect(bulk).toEqual({ approved: [], failed: [{ id, code: seen.code, reason: 'INCOMPLETE', message: expect.stringMatching(/Còn thiếu/) }] });
  });

  it('ghi sổ: lưu phần kế toán, khoá mềm, nhận xử lý thay, cấp mã chính thức, báo posted; ghi sổ lần hai bị chặn', async () => {
    const payload = requested({ projectId: PROJECT.id });
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);

    // Chưa đủ điều kiện (thiếu tài khoản, lý do): người được giao bước thấy trước danh sách còn thiếu.
    await rejects(app.postSourced(cashierA, id, {}), 'FINANCE_POST_INVALID');
    expect((await app.voucher(cashierA, id)).permissions.approveBlockedReason).toMatch(/^Chưa đủ thông tin để ghi sổ\. Còn thiếu: Lý do chi, Tài khoản chi\./);

    const saved = await app.updateVoucher(
      cashierA,
      id,
      accountantInput({ allocation: { type: 'PROJECT', projectId: PROJECT.id }, revision: (await app.voucher(cashierA, id)).revision }),
    );
    expect(saved).toMatchObject({
      content: 'Thanh toán tiền in ấn',
      totalAmount: 2_500_000,
      accountId,
      reasonId,
      allocation: { type: 'PROJECT', projectId: PROJECT.id },
    });
    expect(saved.lines.map((line) => line.total)).toEqual([2_500_000]);
    expect(saved.source).toMatchObject({ handlingBy: cashierA.userId, handlingByName: 'Kế toán A' });

    // Người khác thấy "đang xử lý": chỉ được nhận xử lý thay.
    const approverOnly = { ...cashierB, permissions: ['finance.payment.approve'] };
    const processorOnly = { ...cashierB, permissions: ['finance.payment.approve', 'finance.voucher.source.process'] };
    await rejects(app.postSourced(approverOnly, id, {}), 'FINANCE_FORBIDDEN');
    await rejects(app.takeOverSourced(processorOnly, id), 'FINANCE_FORBIDDEN');
    expect((await app.voucher(processorOnly, id)).permissions.sourced.canTakeOver).toBe(false);
    const seenByB = await app.voucher(cashierB, id);
    expect(seenByB.permissions.sourced).toEqual({ canEditSourced: false, canPost: false, canReturnSource: false, canTakeOver: true, canRetryReversal: false });
    await rejects(app.postSourced(cashierB, id, {}), 'FINANCE_SOURCE_HANDLED');
    await app.takeOverSourced(cashierB, id);
    expect((await app.voucher(cashierB, id)).events.some((e) => e.action === 'TAKEN_OVER' && e.actorName === 'Kế toán B')).toBe(true);

    // Phiên bản cũ bị từ chối.
    await rejects(app.postSourced(cashierB, id, { revision: 1 }), 'FINANCE_REVISION_CONFLICT');

    // Hai người cùng ghi sổ: đúng một lần.
    await app.takeOverSourced(cashierA, id);
    const results = await Promise.allSettled([app.postSourced(cashierA, id, {}), app.postSourced(cashierA, id, {})]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const posted = await app.voucher(cashierA, id);
    expect(posted).toMatchObject({ status: 'APPROVED', code: expect.stringMatching(/^PC-\d{4}-\d{4}$/), decidedBy: cashierA.userId });
    expect(posted.source?.status).toBe('POSTED');
    expect(Number((await pool.query(`SELECT count(*) FROM finance_schema.ledger_entries WHERE voucher_id=$1`, [id])).rows[0].count)).toBe(1);

    const postedEvents = (await outbox(id)).filter((row) => row.event_type === 'finance.voucher.posted');
    expect(postedEvents).toHaveLength(1);
    expect(postedEvents[0].payload.payload).toMatchObject({ instanceId: payload.instanceId, activation: 1, code: posted.code, amount: 2_500_000, postedBy: cashierA.userId });

    await rejects(app.postSourced(cashierA, id, {}), 'FINANCE_SOURCE_STATE');
    await rejects(app.reverse(cashierA, id, 'sai'), 'FINANCE_SOURCE_MANAGED');

    // Yêu cầu đến lại sau khi đã ghi sổ: báo lại posted thay vì tạo gì mới.
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event({ ...payload, activation: 2 }))).toBe('reposted');
  });

  it('kế toán sửa được mọi trường lấy từ hồ sơ, kể cả số tiền: chi một phần, nhân bản phần còn lại cùng dự án; bước chỉ theo phiếu gốc', async () => {
    const payload = requested({ projectId: PROJECT.id });
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    const allocation = { type: 'PROJECT' as const, projectId: PROJECT.id };

    // Hồ sơ đề nghị 2.500.000; kế toán chi 1.500.000 từ tài khoản này, sửa cả nội dung và người nhận.
    const saved = await app.updateVoucher(
      cashierA,
      id,
      accountantInput({
        content: 'Thanh toán đợt 1 tiền in ấn',
        counterpartyName: 'Công ty in Á Châu',
        allocation,
        lines: [{ description: 'Đợt 1', quantity: 1, unitAmount: 1_500_000, total: 0 }],
      }),
    );
    expect(saved).toMatchObject({ content: 'Thanh toán đợt 1 tiền in ấn', counterpartyName: 'Công ty in Á Châu', totalAmount: 1_500_000, allocation: { projectId: PROJECT.id } });
    expect(saved.code).toMatch(/^NHAP_PC_/); // mã phiếu không đổi
    expect(saved.source?.values.amount).toBe(2_500_000); // giá trị hồ sơ đề nghị vẫn giữ để đối chiếu
    expect(saved.events.at(-1)?.note).toContain('2.500.000 → 1.500.000');
    // Hồ sơ được báo lại số tiền đang chờ ghi sổ.
    const linked = (await outbox(id)).filter((row) => row.event_type === 'finance.voucher.linked').at(-1);
    expect(linked?.payload.payload).toMatchObject({ instanceId: payload.instanceId, activation: 1, voucherId: id, amount: 1_500_000 });

    // Ghi sổ với số tiền khác hồ sơ: vẫn báo posted bình thường (Procedure không đối chiếu số tiền).
    await app.postSourced(cashierA, id, {});
    const posted = (await outbox(id)).find((row) => row.event_type === 'finance.voucher.posted');
    expect(posted?.payload.payload).toMatchObject({ instanceId: payload.instanceId, activation: 1, voucherId: id, amount: 1_500_000 });

    // Nhân bản phần còn lại (form tạo mới điền sẵn từ phiếu gốc): phiếu thường, cùng dự án, không gắn hồ sơ.
    const copy = await app.createVoucher(manager, {
      ...accountantInput({ content: 'Thanh toán đợt 2 tiền in ấn', allocation, lines: [{ description: 'Đợt 2', quantity: 1, unitAmount: 1_000_000, total: 0 }] }),
    });
    expect(copy).toMatchObject({ approvalMode: 'DIRECT', source: null, sourceCode: null, allocation: { projectId: PROJECT.id } });
    expect((await pool.query(`SELECT 1 FROM finance_schema.voucher_sources WHERE voucher_id=$1`, [copy.id])).rows).toHaveLength(0);
    await app.submit(manager, copy.id);
    await app.approve(cashierA, copy.id);
    // Phiếu nhân bản không phát sự kiện nào cho hồ sơ.
    expect((await outbox(copy.id)).some((row) => row.event_type.startsWith('finance.voucher.linked') || row.event_type === 'finance.voucher.posted')).toBe(false);

    // Tab Tài chính của dự án: hai phiếu riêng, tổng chi đủ 2.500.000 (dự án dùng chung giữa các test nên so phần tăng thêm).
    const project = await listProjectVouchers(pool, tenantId, PROJECT.id);
    const mine = project.items.filter((item) => item.id === id || item.id === copy.id);
    expect(mine.map((item) => [item.link, item.status, item.totalAmount]).sort()).toEqual([
      ['ALLOCATION', 'APPROVED', 1_000_000],
      ['ALLOCATION', 'APPROVED', 1_500_000],
    ]);
    expect(project.totals.paid).toBeGreaterThanOrEqual(2_500_000);
  });

  it('Huỷ phiếu có nguồn đang chờ ghi sổ: xoá phiếu và nguồn, báo hồ sơ "trả về"; hồ sơ tới lại bước Tài chính thì có phiếu mới', async () => {
    const payload = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    const seen = await app.voucher(cashierA, id);
    expect(seen.permissions.canCancel).toBe(true);
    expect((await app.voucher(viewer, id)).permissions.canCancel).toBe(false);
    await rejects(app.cancel(outsider, {}, id), 'FINANCE_FORBIDDEN'); // có quyền duyệt nhưng không được giao bước

    expect(await app.cancel(cashierA, {}, id)).toEqual({ id, code: seen.code, deleted: true });
    expect((await pool.query(`SELECT 1 FROM finance_schema.vouchers WHERE id=$1`, [id])).rows).toHaveLength(0);
    expect((await pool.query(`SELECT 1 FROM finance_schema.voucher_sources WHERE instance_id=$1`, [payload.instanceId])).rows).toHaveLength(0);
    const events = await outbox(id);
    const returned = events.find((row) => row.event_type === 'finance.voucher.returned');
    expect(returned?.payload.payload).toMatchObject({
      instanceId: payload.instanceId,
      stepInstanceId: payload.stepInstanceId,
      activation: 1,
      voucherId: id,
      actorId: cashierA.userId,
      reason: expect.stringContaining(`Kế toán huỷ phiếu ${seen.code}`),
    });
    // Dấu vết của lần xoá: sự kiện status-changed (CANCELLED) trong outbox, vì nhật ký phiếu xoá theo phiếu.
    const trace = await pool.query(`SELECT 1 FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type='finance.voucher.status-changed'`, [id]);
    expect(trace.rows).toHaveLength(1);

    // Hồ sơ tới lại bước Tài chính (lần kích hoạt mới): tạo phiếu mới cho hồ sơ.
    const again = { ...payload, activation: 2 };
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(again))).toBe('created');
    const fresh = await voucherIdOf(payload.instanceId);
    expect(fresh).not.toBe(id);
    expect((await app.voucher(cashierA, fresh)).source).toMatchObject({ activation: 2, status: 'OPEN' });
  });

  it('Huỷ phiếu có nguồn đã trả hồ sơ: chỉ xoá (đã báo trả về rồi); phiếu đã ghi sổ thì chỉ huỷ hiệu lực hồ sơ', async () => {
    const payload = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    await app.returnSourced(cashierA, id, { reason: 'Sai người nhận' });
    expect((await app.voucher(cashierA, id)).permissions.canCancel).toBe(true);
    expect((await app.cancel(cashierA, {}, id)).deleted).toBe(true);
    expect((await outbox(id)).filter((row) => row.event_type === 'finance.voucher.returned')).toHaveLength(1);

    const { id: postedId } = await postedFromInstanceForCancel();
    expect((await app.voucher(cashierA, postedId)).permissions.canCancel).toBe(false);
    await rejects(app.cancel(cashierA, {}, postedId), 'FINANCE_SOURCE_MANAGED');
  });

  /** Hồ sơ tới bước Tài chính, kế toán nhập và ghi sổ (dùng cho test Huỷ). */
  const postedFromInstanceForCancel = async () => {
    const payload = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    await app.updateVoucher(cashierA, id, accountantInput());
    // Ghi sổ qua duyệt hàng loạt: phiếu từ quy trình đủ thông tin đi đúng đường ghi sổ của phiếu có nguồn.
    const bulk = await app.bulkApprove(cashierA, { ids: [id] });
    expect(bulk.failed).toEqual([]);
    expect(bulk.approved).toEqual([{ id, code: expect.not.stringMatching(/^NHAP_/) }]);
    expect((await app.voucher(cashierA, id)).status).toBe('APPROVED');
    return { payload, id };
  };

  it('quyền thao tác do Procedure quyết (D8): có quyền duyệt mà không được giao bước thì bị chặn; Procedure sập thì từ chối', async () => {
    const payload = requested({ assigneeIds: [], assigneeSubjects: [{ subjectType: 'position', subjectId: randomUUID(), subjectLabel: 'Kế toán' }] });
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);

    const seen = await app.voucher(outsider, id);
    expect(seen.source?.canAct).toBe(false);
    expect(seen.permissions.sourced.canPost).toBe(false);
    await rejects(app.postSourced(outsider, id, {}), 'FINANCE_FORBIDDEN');
    await rejects(app.returnSourced(outsider, id, { reason: 'x' }), 'FINANCE_FORBIDDEN');
    await rejects(app.postSourced(viewer, id, {}), 'FINANCE_FORBIDDEN'); // chỉ có quyền xem

    pe.available = false;
    const offline = await app.voucher(cashierA, id);
    expect(offline.source).toMatchObject({ canAct: null, canActReason: expect.stringContaining('Không xác minh được') });
    await rejects(app.postSourced(cashierA, id, {}), 'FINANCE_STEP_UNVERIFIED');
  });

  it('quyền xử lý thay (override): không được giao bước vẫn lưu và ghi sổ được; bước không còn chờ thì vẫn chặn', async () => {
    const payload = requested({ assigneeIds: [], assigneeSubjects: [{ subjectType: 'position', subjectId: randomUUID(), subjectLabel: 'Kế toán' }] });
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    const chief = actor('Kế toán trưởng', ['finance.payment.approve', 'finance.voucher.source.process', 'finance.voucher.source.override']);
    const overrideOnly = actor('Chỉ có quyền thay', ['finance.voucher.source.override', 'finance.voucher.source.process']);

    // Thiếu quyền duyệt loại phiếu thì quyền thay cũng không đủ.
    await rejects(app.postSourced(overrideOnly, id, {}), 'FINANCE_FORBIDDEN');
    // Hồ sơ chặn vì lý do khác (bước không còn chờ): không vượt được.
    pe.stale = true;
    expect((await app.voucher(chief, id)).source?.canAct).toBe(false);
    await rejects(app.postSourced(chief, id, {}), 'FINANCE_FORBIDDEN');
    pe.stale = false;

    const seen = await app.voucher(chief, id);
    expect(seen.source?.canAct).toBe(true);
    const saved = await app.updateVoucher(chief, id, accountantInput({ revision: seen.revision }));
    expect(saved.source).toMatchObject({ handlingBy: chief.userId });
    const posted = await app.postSourced(chief, id, {});
    expect(posted.status).toBe('APPROVED');
    // Người không có quyền thay vẫn bị chặn như cũ.
    await rejects(app.postSourced(outsider, id, {}), 'FINANCE_FORBIDDEN');
  });

  it('trả hồ sơ: bắt buộc lý do, báo returned, phiếu chỉ xem; hồ sơ quay lại thì cập nhật đúng phiếu đó, giữ phần kế toán đã nhập', async () => {
    const payload = requested({ projectId: PROJECT.id });
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    await app.updateVoucher(cashierA, id, accountantInput());

    await rejects(app.returnSourced(cashierA, id, { reason: '  ' }), 'FINANCE_INVALID');
    const returned = await app.returnSourced(cashierA, id, { reason: 'Sai số tài khoản người nhận' });
    expect(returned.source?.status).toBe('RETURNED');
    expect(returned.permissions.sourced.canPost).toBe(false);
    const returnedEvent = (await outbox(id)).find((row) => row.event_type === 'finance.voucher.returned');
    expect(returnedEvent?.payload.payload).toMatchObject({ instanceId: payload.instanceId, activation: 1, reason: 'Sai số tài khoản người nhận', actorId: cashierA.userId });
    await rejects(app.updateVoucher(cashierA, id, accountantInput()), 'FINANCE_SOURCE_STATE');

    // Sự kiện cũ (lần kích hoạt trước) đến muộn: bỏ qua.
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(payload))).toBe('ignored');

    const again = { ...payload, activation: 2, stepInstanceId: randomUUID(), values: { ...payload.values, amount: 3_000_000, counterpartyAccountNo: '999' } };
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(again))).toBe('updated');
    const updated = await app.voucher(cashierA, id);
    expect(updated).toMatchObject({ totalAmount: 3_000_000, accountId, reasonId, status: 'DRAFT' });
    expect(updated.source).toMatchObject({ status: 'OPEN', activation: 2, handlingBy: null });
    expect(updated.lines.map((line) => line.total)).toEqual([3_000_000]);
    expect(Number((await pool.query(`SELECT count(*) FROM finance_schema.voucher_sources WHERE instance_id=$1`, [payload.instanceId])).rows[0].count)).toBe(1);

    await app.postSourced(cashierA, id, {});
    const posted = (await outbox(id)).find((row) => row.event_type === 'finance.voucher.posted');
    expect(posted?.payload.payload).toMatchObject({ activation: 2, stepInstanceId: again.stepInstanceId, amount: 3_000_000 });
  });

  it('lý do chi điền sẵn theo phiếu đã ghi sổ gần nhất của cùng quy trình', async () => {
    const definitionId = randomUUID();
    const receive = async (over: Partial<FinanceStepVoucherRequestedPayload> = {}) => {
      const payload = requested({ definitionId, ...over });
      await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
      return { payload, voucher: await app.voucher(manager, await voucherIdOf(payload.instanceId)) };
    };
    const reason = await app.saveReason(manager, null, { kind: 'PAYMENT', code: 'IN', name: 'In ấn' });

    const first = await receive();
    await app.updateVoucher(cashierA, first.voucher.id, accountantInput({ reasonId: reason.id }));
    // Phiếu trước còn nháp: chưa lấy lý do của nó.
    expect((await receive()).voucher.reasonId).toBeNull();
    const posted = await app.postSourced(cashierA, first.voucher.id, {});

    const next = await receive();
    expect(next.voucher.reasonId).toBe(reason.id);
    expect(next.voucher.events[0].note).toBe(`Tạo từ hồ sơ ${next.payload.instanceCode} (bước Chi tiền). Lý do chi theo phiếu ${posted.code}.`);
    expect((await receive({ definitionId: randomUUID() })).voucher.reasonId).toBeNull();
    expect((await receive({ definitionId: '' })).voucher.reasonId).toBeNull();
    expect((await receive({ voucherKind: 'RECEIPT' })).voucher.reasonId).toBeNull();

    // Hồ sơ quay lại: lý do kế toán đã đổi vẫn giữ.
    await app.updateVoucher(cashierA, next.voucher.id, accountantInput());
    await app.returnSourced(cashierA, next.voucher.id, { reason: 'Sai số tiền' });
    await receiveFinanceProcedureEvent(pool, tenantId, event({ ...next.payload, activation: 2, stepInstanceId: randomUUID() }));
    expect((await app.voucher(cashierA, next.voucher.id)).reasonId).toBe(reasonId);

    await app.saveReason(manager, reason.id, { kind: 'PAYMENT', code: 'IN', name: 'In ấn', isActive: false });
    expect((await receive()).voucher.reasonId).toBeNull();
  });

  it('bộ lọc: chờ tôi ghi sổ (gán thẳng hoặc qua Procedure), chờ ghi sổ (tất cả), từ quy trình, tìm theo mã hồ sơ', async () => {
    const direct = requested({ assigneeIds: [cashierB.userId] });
    const viaPosition = requested({ assigneeIds: [], assigneeSubjects: [{ subjectType: 'position', subjectId: randomUUID() }] });
    const notMine = requested({ assigneeIds: [cashierA.userId] });
    for (const payload of [direct, viaPosition, notMine]) await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const [directId, viaPositionId, notMineId] = await Promise.all([direct, viaPosition, notMine].map((p) => voucherIdOf(p.instanceId)));

    pe.allowed = new Set([cashierB.userId]); // B giữ chức danh của bước
    const mine = await app.listVouchers(cashierB, { kind: 'PAYMENT', scope: 'to-post', pageSize: 100 });
    const mineIds = mine.items.map((item) => item.id);
    expect(mineIds).toEqual(expect.arrayContaining([directId, viaPositionId]));
    expect(mineIds).not.toContain(notMineId);

    const all = await app.listVouchers(cashierB, { kind: 'PAYMENT', scope: 'awaiting-post', pageSize: 100 });
    expect(all.items.map((item) => item.id)).toEqual(expect.arrayContaining([directId, viaPositionId, notMineId]));
    expect((await app.listVouchers(viewer, { kind: 'PAYMENT', scope: 'awaiting-post' })).total).toBe(0);

    const sourced = await app.listVouchers(viewer, { kind: 'PAYMENT', source: 'procedure', pageSize: 100 });
    expect(sourced.items.every((item) => item.approvalMode === 'INHERITED' && item.sourceCode)).toBe(true);
    const found = await app.listVouchers(viewer, { kind: 'PAYMENT', search: direct.instanceCode, pageSize: 100 });
    expect(found.items.map((item) => item.id)).toContain(directId);
  });

  it('phiếu cần tôi xử lý (thẻ Bảng điều khiển): chờ duyệt và chờ ghi sổ theo quyền, không lộ phiếu của người khác', async () => {
    const approver = actor('Người duyệt', ['finance.payment.approve', 'finance.voucher.source.process']);
    const noProcess = actor('Chỉ duyệt', ['finance.payment.approve']);
    const assigned = requested({ assigneeIds: [approver.userId] });
    const other = requested({ assigneeIds: [cashierA.userId] });
    for (const payload of [assigned, other]) await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const [assignedId, otherId] = await Promise.all([assigned, other].map((p) => voucherIdOf(p.instanceId)));
    pe.allowed = new Set([cashierA.userId]);
    const pending = await app.createVoucher(manager, accountantInput({ content: 'Phiếu chờ duyệt cho thẻ' }));
    await app.submit(manager, pending.id);

    const mine = await app.myTasks(approver, 20);
    expect(mine.canProcess).toBe(true);
    const task = (id: string) => mine.items.find((item) => item.id === id);
    expect(task(assignedId)).toMatchObject({ task: 'to-post', kind: 'PAYMENT', amount: 2_500_000, path: `/modules/finance/payments/${assignedId}` });
    expect(task(otherId)).toBeUndefined();
    expect(task(pending.id)).toMatchObject({ task: 'to-approve', title: 'Phiếu chờ duyệt cho thẻ', status: 'PENDING', createdByName: manager.displayName });
    expect(mine.groups).toEqual(expect.arrayContaining([expect.objectContaining({ task: 'to-post', path: '/modules/finance/payments?scope=to-post' }), expect.objectContaining({ task: 'to-approve', path: '/modules/finance/payments?scope=to-approve' })]));
    expect(mine.total).toBe(mine.groups.reduce((sum, group) => sum + group.total, 0));
    // Số đếm khớp đúng bộ lọc của danh sách phiếu.
    expect(mine.groups.find((group) => group.task === 'to-approve')?.total).toBe((await app.listVouchers(approver, { kind: 'PAYMENT', scope: 'to-approve' })).total);
    expect(mine.groups.find((group) => group.task === 'to-post')?.total).toBe((await app.listVouchers(approver, { kind: 'PAYMENT', scope: 'to-post' })).total);

    // Không có quyền xử lý phiếu có nguồn: chỉ còn việc duyệt. Người lập không tự duyệt phiếu của mình.
    expect((await app.myTasks(noProcess, 20)).groups.every((group) => group.task === 'to-approve')).toBe(true);
    expect((await app.myTasks(manager, 20)).items.some((item) => item.id === pending.id)).toBe(false);
    // Chỉ xem hoặc chỉ lập phiếu: không có việc, không có số liệu.
    expect(await app.myTasks(viewer)).toEqual({ canProcess: false, total: 0, items: [], groups: [] });
    expect(await app.myTasks(requester)).toEqual({ canProcess: false, total: 0, items: [], groups: [] });
  });

  /* ---------------------- Giai đoạn 5: hồ sơ huỷ / huỷ hiệu lực ---------------------- */

  const instanceEvent = (type: 'procedure.instance.completed' | 'procedure.instance.reversed', payload: Record<string, unknown>): IntegrationEventEnvelope => ({
    id: randomUUID(),
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    tenantId,
    source: 'procedure-engine',
    correlationId: String(payload.instanceId),
    payload: { sourceType: 'manual', sourceId: randomUUID(), ...payload },
  });
  const reversed = (instanceId: string, reason = 'Nhập sai hồ sơ') =>
    instanceEvent('procedure.instance.reversed', { instanceId, instanceCode: 'PR', reason, reversedBy: manager.userId, reversedByName: 'Quản trị' });
  const lockBooks = (until: string | null) =>
    pool.query(
      `INSERT INTO finance_schema.settings (tenant_id, books_locked_until) VALUES ($1,$2)
       ON CONFLICT (tenant_id) DO UPDATE SET books_locked_until=EXCLUDED.books_locked_until`,
      [tenantId, until],
    );
  const balance = async () =>
    Number(
      (await pool.query(`SELECT COALESCE(SUM(amount),0) AS s FROM finance_schema.ledger_entries WHERE account_id=$1`, [accountId])).rows[0].s,
    );
  /** Hồ sơ tới bước Tài chính, kế toán nhập và ghi sổ. */
  const postedFromInstance = async () => {
    const payload = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    await app.updateVoucher(cashierA, id, accountantInput());
    await app.postSourced(cashierA, id, {});
    return { payload, id };
  };

  it('huỷ hiệu lực hồ sơ sau khi ghi sổ: đảo phiếu vào hôm nay, phiếu ĐÃ HUỶ, nguồn đóng; sự kiện giao lại không đảo hai lần', async () => {
    const { payload, id } = await postedFromInstance();
    const before = await balance();
    expect(await app.instanceReversalCheck(tenantId, payload.instanceId)).toEqual({ allowed: true });

    const first = reversed(payload.instanceId);
    expect(isFinanceProcedureEvent(first)).toBe(true);
    expect(await receiveFinanceProcedureEvent(pool, tenantId, first)).toBe('applied');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, first)).toBe('ignored');
    expect(await balance()).toBe(before + 2_500_000);

    const voucher = await app.voucher(cashierA, id);
    expect(voucher).toMatchObject({ status: 'CANCELLED', code: expect.stringMatching(/^PC-\d{4}-\d{4}$/), decidedBy: manager.userId });
    expect(voucher.source?.status).toBe('CLOSED');
    expect(voucher.events.some((e) => e.action === 'REVERSED' && e.note?.includes('bị huỷ hiệu lực: Nhập sai hồ sơ'))).toBe(true);
    const reversals = (await pool.query(`SELECT posted_date, is_reversal FROM finance_schema.ledger_entries WHERE voucher_id=$1 AND is_reversal`, [id])).rows;
    expect(reversals).toHaveLength(1);
    expect(await receiveFinanceProcedureEvent(pool, tenantId, reversed(payload.instanceId))).toBe('ignored'); // phiếu đã huỷ
  });

  it('huỷ ghi sổ phiếu từ hồ sơ: đảo bút toán, phiếu về nháp giữ mã, nguồn chờ ghi sổ lần mới, báo unposted; ghi sổ lại dùng lần mới và không cấp mã mới', async () => {
    const unposter = actor('Kế toán trưởng', ['finance.payment.approve', 'finance.voucher.source.process', 'finance.voucher.source.unpost']);
    const before = await balance();
    const { payload, id } = await postedFromInstance();
    const posted = await app.voucher(cashierA, id);
    const officialCode = posted.code;
    expect(officialCode).toMatch(/^PC-\d{4}-\d{4}$/);
    expect(await balance()).toBe(before - 2_500_000);

    // Quyền riêng: người chỉ có quyền xử lý/đảo thường không thấy nút và bị chặn; người có quyền thấy nút.
    expect(posted.permissions.sourced.canUnpost).toBeUndefined();
    expect((await app.voucher(unposter, id)).permissions.sourced.canUnpost).toBe(true);
    await rejects(app.unpostSourced(cashierA, id, { reason: 'Nhập sai số tiền' }), 'FINANCE_FORBIDDEN');
    await rejects(app.unpostSourced(unposter, id, { reason: ' a ' }), 'FINANCE_INVALID');
    await rejects(app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền', revision: 1 }), 'FINANCE_REVISION_CONFLICT');

    // Procedure không cho mở lại, hoặc không hỏi được: không đổi gì (fail closed).
    pe.unpost = { allowed: false, reason: 'Bước sau đã có người xử lý.' };
    await rejects(app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền' }), 'FINANCE_UNPOST_PROCEDURE');
    pe.unpost = { allowed: true, reason: undefined };
    pe.available = false;
    await rejects(app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền' }), 'FINANCE_PROCEDURE_UNAVAILABLE');
    pe.available = true;
    expect(await balance()).toBe(before - 2_500_000);
    expect((await app.voucher(cashierA, id)).status).toBe('APPROVED');

    const result = await app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền' });
    expect(result).toMatchObject({ status: 'DRAFT', code: officialCode, decidedBy: null });
    expect(result.source).toMatchObject({ status: 'OPEN', activation: 2 });
    expect(await balance()).toBe(before);
    expect(Number((await pool.query(`SELECT count(*) FROM finance_schema.ledger_entries WHERE voucher_id=$1`, [id])).rows[0].count)).toBe(2);
    expect(result.events.some((e) => e.action === 'REVERSED' && e.actorName === 'Kế toán trưởng' && e.note?.includes('Nhập sai số tiền'))).toBe(true);
    const unposted = (await outbox(id)).filter((row) => row.event_type === 'finance.voucher.unposted');
    expect(unposted).toHaveLength(1);
    expect(unposted[0].payload.payload).toMatchObject({
      instanceId: payload.instanceId,
      stepInstanceId: payload.stepInstanceId,
      activation: 1,
      newActivation: 2,
      voucherId: id,
      code: officialCode,
      reason: 'Nhập sai số tiền',
      actorId: unposter.userId,
    });

    // Đã huỷ ghi sổ rồi thì không huỷ lần hai; phiếu về lại luồng chờ ghi sổ thường (lần kích hoạt mới).
    await rejects(app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền' }), 'FINANCE_SOURCE_STATE');
    expect((await app.voucher(cashierA, id)).permissions.sourced).toMatchObject({ canEditSourced: true, canPost: true });

    // Ghi sổ lại: mã chính thức giữ nguyên, báo posted với lần mới (Procedure hoàn thành lại hồ sơ).
    await app.postSourced(cashierA, id, {});
    const again = await app.voucher(cashierA, id);
    expect(again).toMatchObject({ status: 'APPROVED', code: officialCode });
    expect(again.source?.status).toBe('POSTED');
    expect(await balance()).toBe(before - 2_500_000);
    const postedEvents = (await outbox(id)).filter((row) => row.event_type === 'finance.voucher.posted');
    expect(postedEvents.map((row) => row.payload.payload['activation'])).toEqual([1, 2]);
    expect((await app.voucher(unposter, id)).permissions.sourced.canUnpost).toBe(true);
  });

  it('huỷ ghi sổ: kỳ hôm nay đã khoá sổ thì chặn trước khi hỏi Procedure, không đổi gì', async () => {
    const unposter = actor('Kế toán trưởng', ['finance.payment.approve', 'finance.voucher.source.process', 'finance.voucher.source.unpost']);
    const { id } = await postedFromInstance();
    const before = await balance();
    const calls = pe.unpostCalls;
    await lockBooks(today);
    try {
      await rejects(app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền' }), 'FINANCE_UNPOST_BLOCKED');
    } finally {
      await lockBooks(null);
    }
    expect(pe.unpostCalls).toBe(calls);
    expect(await balance()).toBe(before);
    expect((await app.voucher(cashierA, id)).status).toBe('APPROVED');
  });

  it('huỷ ghi sổ chỉ áp cho phiếu từ hồ sơ Quy trình: phiếu nháp chưa ghi sổ bị từ chối', async () => {
    const unposter = actor('Kế toán trưởng', ['finance.payment.approve', 'finance.voucher.source.process', 'finance.voucher.source.unpost']);
    const payload = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const id = await voucherIdOf(payload.instanceId);
    await rejects(app.unpostSourced(unposter, id, { reason: 'Nhập sai số tiền' }), 'FINANCE_SOURCE_STATE');
  });

  it('kỳ hiện tại đã khoá sổ: reversal-check chặn; nếu vẫn huỷ hiệu lực thì nguồn chờ đảo (không ném lỗi), mở khoá thì đảo lại được', async () => {
    const { payload, id } = await postedFromInstance();
    await lockBooks(today);
    try {
      const check = await app.instanceReversalCheck(tenantId, payload.instanceId);
      expect(check.allowed).toBe(false);
      expect(check.reason).toContain('Sổ đã khoá');

      expect(await receiveFinanceProcedureEvent(pool, tenantId, reversed(payload.instanceId))).toBe('conflict');
      const pending = await app.voucher(cashierA, id);
      expect(pending.status).toBe('APPROVED');
      expect(pending.source).toMatchObject({ status: 'REVERSAL_PENDING', reversalReason: expect.stringContaining('Nhập sai hồ sơ'), reversalError: expect.stringContaining('Sổ đã khoá') });
      expect(pending.permissions.sourced.canRetryReversal).toBe(true);
      expect((await app.voucher(viewer, id)).permissions.sourced.canRetryReversal).toBe(false);
      expect(Number((await pool.query(`SELECT count(*) FROM finance_schema.ledger_entries WHERE voucher_id=$1 AND is_reversal`, [id])).rows[0].count)).toBe(0);

      await rejects(app.retrySourceReversal(cashierA, id), 'FINANCE_SOURCE_REVERSAL'); // vẫn khoá
      await rejects(app.retrySourceReversal(viewer, id), 'FINANCE_FORBIDDEN');
    } finally {
      await lockBooks(null);
    }
    const done = await app.retrySourceReversal(cashierA, id);
    expect(done.status).toBe('CANCELLED');
    expect(done.source?.status).toBe('CLOSED');
    expect(done.decidedBy).toBe(cashierA.userId);
  });

  it('hồ sơ bị huỷ hoặc từ chối khi phiếu còn nháp: phiếu ĐÃ HUỶ không bút toán; hồ sơ hoàn tất bình thường thì bỏ qua', async () => {
    const cancelled = requested();
    const rejected = requested();
    for (const p of [cancelled, rejected]) await receiveFinanceProcedureEvent(pool, tenantId, event(p));
    const done = instanceEvent('procedure.instance.completed', { instanceId: cancelled.instanceId, status: 'completed' });
    expect(await receiveFinanceProcedureEvent(pool, tenantId, done)).toBe('ignored');

    const cancelEvent = instanceEvent('procedure.instance.completed', { instanceId: cancelled.instanceId, status: 'cancelled', actorId: manager.userId });
    expect(await receiveFinanceProcedureEvent(pool, tenantId, cancelEvent)).toBe('applied');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, cancelEvent)).toBe('ignored');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, instanceEvent('procedure.instance.completed', { instanceId: rejected.instanceId, status: 'rejected' }))).toBe(
      'applied',
    );
    for (const p of [cancelled, rejected]) {
      const voucher = await app.voucher(cashierA, await voucherIdOf(p.instanceId));
      expect(voucher.status).toBe('CANCELLED');
      expect(voucher.code).toMatch(/^NHAP_PC_/);
      expect(voucher.source?.status).toBe('CLOSED');
      expect(voucher.permissions.sourced.canPost).toBe(false);
    }
    expect((await app.voucher(cashierA, await voucherIdOf(rejected.instanceId))).events.some((e) => e.note?.includes('bị từ chối'))).toBe(true);
  });

  it('hồ sơ không có phiếu: bỏ qua, không ghi hộp thư; reversal-check cho phép (kể cả phiếu nháp)', async () => {
    const stranger = randomUUID();
    const before = Number((await pool.query(`SELECT count(*) FROM finance_schema.procedure_inbox`)).rows[0].count);
    expect(await receiveFinanceProcedureEvent(pool, tenantId, reversed(stranger))).toBe('ignored');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, instanceEvent('procedure.instance.completed', { instanceId: stranger, status: 'cancelled' }))).toBe('ignored');
    expect(Number((await pool.query(`SELECT count(*) FROM finance_schema.procedure_inbox`)).rows[0].count)).toBe(before);
    expect(await app.instanceReversalCheck(tenantId, stranger)).toEqual({ allowed: true });
    expect(await app.instanceReversalCheck(tenantId, 'khong-phai-uuid')).toEqual({ allowed: true });

    const draft = requested();
    await receiveFinanceProcedureEvent(pool, tenantId, event(draft));
    expect(await app.instanceReversalCheck(tenantId, draft.instanceId)).toEqual({ allowed: true });
    expect(await receiveFinanceProcedureEvent(pool, tenantId, { ...reversed(draft.instanceId), source: 'hrm' })).toBe('ignored');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, reversed(draft.instanceId))).toBe('applied');
    expect((await app.voucher(cashierA, await voucherIdOf(draft.instanceId))).status).toBe('CANCELLED');
  });

  it('payload hỏng bị từ chối; sự kiện không do Procedure phát bị bỏ qua', async () => {
    await expect(receiveFinanceProcedureEvent(pool, tenantId, event({ ...requested(), instanceId: 'x' }))).rejects.toThrow('instanceId');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(requested(), { source: 'hrm' }))).toBe('ignored');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(requested(), { tenantId: randomUUID() }))).toBe('ignored');
  });
});
