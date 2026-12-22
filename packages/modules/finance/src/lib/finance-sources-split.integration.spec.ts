import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import type {
  FinanceStepVoucherAllocation,
  FinanceStepVoucherRequestedPayload,
  SaveFinanceVoucherRequest,
} from '@enterprise-platform/contracts-finance';
import type { Pool } from 'pg';
import { FinanceApplication } from './application/finance.application.js';
import type { FinanceActor } from './domain/finance.access.js';
import { FakeFinanceStorage, TestFinanceDatabase, dropTestDatabase } from './finance-test-support.js';
import { todayVn } from './infrastructure/finance.database.js';
import { receiveFinanceProcedureEvent } from './infrastructure/procedure-events.js';
import { voucherSourceSplitReady } from './infrastructure/voucher-sources.store.js';
import { listProjectVouchers } from './infrastructure/vouchers.store.js';

/**
 * Hồ sơ nhiều dự án: bước Tài chính tách mỗi dự án một phiếu. Chạy trên PostgreSQL thật (mọi migration của Tài chính, gồm pha
 * 2), Procedure/Workspace giả lập bằng fetch. Mỗi phiếu xử lý độc lập theo đúng luật phiếu đơn.
 */
const integration = process.env.FINANCE_TEST_ADMIN_URL ? describe : describe.skip;

const PE = 'http://pe.test/api/procedure';
const WS = 'http://ws.test/api/workspace';

integration('Tài chính: hồ sơ nhiều dự án, mỗi dự án một phiếu (PostgreSQL)', () => {
  const databaseName = 'finance_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const today = todayVn();
  let admin: ReturnType<typeof createPostgresPool>;
  let pool: Pool;
  let app: FinanceApplication;
  const originalFetch = global.fetch;

  const actor = (name: string, permissions: string[]): FinanceActor => ({ tenantId, userId: randomUUID(), displayName: name, permissions });
  const requester = actor('Người đề nghị', ['finance.payment.create']);
  const cashier = actor('Kế toán', [
    'finance.payment.approve',
    'finance.payment.reverse',
    'finance.payment.delete',
    'finance.voucher.source.process',
    'finance.voucher.source.take_over',
    'finance.voucher.source.unpost',
  ]);
  const manager = actor('Quản trị tài chính', ['finance.manage']);

  const projects = Array.from({ length: 60 }, (_, index) => ({
    id: randomUUID(),
    code: `DA${String(index + 1).padStart(3, '0')}`,
    name: `Dự án ${index + 1}`,
    status: 'active',
  }));
  const [A, B, C, D] = projects as [(typeof projects)[0], (typeof projects)[0], (typeof projects)[0], (typeof projects)[0]];
  const pe = { allowed: true };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(PE)) {
      if (/\/can-act$/.test(url) && init?.method === 'POST') return json(pe.allowed ? { allowed: true } : { allowed: false, notAssigned: true, reason: 'x' });
      if (/\/unpost-check\?activation=\d+$/.test(url)) return json({ allowed: true });
      return json({}, 404);
    }
    if (url.startsWith(WS)) {
      const found = projects.find((project) => url.slice(WS.length) === `/v1/internal/projects/${project.id}`);
      return found ? json(found) : json({}, 404);
    }
    return originalFetch(input as string, init);
  });

  const allocation = (project: (typeof projects)[0], amount: number, index: number, over: Partial<FinanceStepVoucherAllocation> = {}) =>
    ({
      key: randomUUID(),
      index,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      amount,
      content: `Thanh toán ${project.code}`,
      counterpartyName: 'Công ty X',
      counterpartyAccountNo: '0123',
      counterpartyBank: 'VCB',
      voucherDate: null,
      ...over,
    }) satisfies FinanceStepVoucherAllocation;

  const requested = (allocations: FinanceStepVoucherAllocation[], over: Partial<FinanceStepVoucherRequestedPayload> = {}): FinanceStepVoucherRequestedPayload => ({
    instanceId: randomUUID(),
    instanceCode: `PR-${Math.floor(Math.random() * 100_000)}`,
    instanceTitle: 'Thanh toán nhiều dự án',
    definitionId: randomUUID(),
    definitionName: 'Đề nghị thanh toán',
    stepInstanceId: randomUUID(),
    stepName: 'Chi tiền',
    activation: 1,
    voucherKind: 'PAYMENT',
    values: {
      amount: allocations.reduce((sum, item) => sum + item.amount, 0),
      content: 'Thanh toán chung',
      counterpartyName: 'Công ty X',
      counterpartyAccountNo: '0123',
      counterpartyBank: 'VCB',
      voucherDate: null,
    },
    projectId: allocations[0]?.projectId,
    initiatedBy: requester.userId,
    initiatedByName: requester.displayName,
    assigneeIds: [cashier.userId],
    assigneeSubjects: [],
    requestedAt: new Date().toISOString(),
    allocations,
    ...over,
  });
  const event = (payload: FinanceStepVoucherRequestedPayload): IntegrationEventEnvelope => ({
    id: randomUUID(),
    type: 'procedure.step.finance_voucher_requested',
    version: 1,
    occurredAt: new Date().toISOString(),
    tenantId,
    source: 'procedure-engine',
    correlationId: payload.instanceId,
    payload,
  });
  const sources = async (instanceId: string) =>
    (
      await pool.query(
        `SELECT s.voucher_id, s.allocation_key, s.status, s.activation, v.status AS voucher_status, v.total_amount, v.alloc_project_id
           FROM finance_schema.voucher_sources s LEFT JOIN finance_schema.vouchers v ON v.id = s.voucher_id
          WHERE s.instance_id=$1 ORDER BY s.created_at`,
        [instanceId],
      )
    ).rows as { voucher_id: string; allocation_key: string; status: string; activation: number; voucher_status: string; total_amount: string; alloc_project_id: string }[];
  const byKey = async (instanceId: string, key: string) => (await sources(instanceId)).find((row) => row.allocation_key === key);
  const outbox = async (voucherId: string) =>
    (
      await pool.query(`SELECT event_type, payload FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type LIKE 'finance.voucher.%' ORDER BY occurred_at, id`, [
        voucherId,
      ])
    ).rows.filter((row) => !row.event_type.startsWith('finance.voucher.needs') && row.event_type !== 'finance.voucher.status-changed') as {
      event_type: string;
      payload: { payload: Record<string, unknown> };
    }[];

  let accountId: string;
  let reasonId: string;
  let groupId: string;
  const accountantInput = (amount: number, content: string, projectId: string): SaveFinanceVoucherRequest => ({
    kind: 'PAYMENT',
    voucherDate: today,
    postingDate: today,
    content,
    reasonId,
    accountId,
    counterpartyGroupId: groupId,
    counterpartyName: 'Công ty X',
    counterpartyAccountNo: '0123',
    counterpartyBank: 'VCB',
    lines: [{ description: content, quantity: 1, unitAmount: amount, total: 0 }],
    allocation: { type: 'PROJECT', projectId },
  });
  /** Kế toán nhập phần kế toán rồi ghi sổ một phiếu. */
  const post = async (voucherId: string) => {
    const voucher = await app.voucher(cashier, voucherId);
    await app.updateVoucher(cashier, voucherId, { ...accountantInput(voucher.totalAmount, voucher.content, voucher.allocation?.projectId as string), revision: voucher.revision });
    return app.postSourced(cashier, voucherId, {});
  };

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
      await app.saveAccount(manager, null, { code: 'VCB', name: 'Vietcombank', accountType: 'BANK', bankName: 'VCB', accountNumber: '0011', openingBalance: 10_000_000_000, openingDate: '2026-01-01' })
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
    pe.allowed = true;
  });

  it('pha 2 chưa áp (còn unique một hồ sơ một phiếu): capabilities không báo tách phiếu; áp rồi thì báo', async () => {
    await pool.query(`ALTER TABLE finance_schema.voucher_sources ADD CONSTRAINT uq_finance_voucher_sources_instance UNIQUE (tenant_id, instance_id)`);
    expect(await voucherSourceSplitReady(pool)).toBe(false);
    expect(await app.integrationCapabilities(tenantId)).toEqual({ voucherKinds: ['PAYMENT', 'RECEIPT'] });
    // Phiếu đơn vẫn chạy y như cũ khi pha 2 chưa áp.
    const single = requested([], { allocations: undefined, projectId: A.id });
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(single))).toBe('created');
    expect((await sources(single.instanceId)).map((row) => row.allocation_key)).toEqual(['']);
    await pool.query(await readFile(resolve(process.cwd(), '../../../migrations/tenant/finance/0017-voucher-sources-drop-instance-unique.sql'), 'utf8'));
    expect(await voucherSourceSplitReady(pool)).toBe(true);
    expect((await app.integrationCapabilities(tenantId)).splitByProject).toBe(true);
  });

  it('N dòng → N phiếu đúng dự án, đúng số tiền; giao lại sự kiện không sinh trùng; phiếu biết "i/N" và các phiếu anh em', async () => {
    const rows = [allocation(A, 1_000_000, 1), allocation(B, 2_000_000, 2), allocation(C, 3_500_000, 3, { content: null, counterpartyName: 'Nhà thầu C' })];
    const payload = requested(rows);
    const first = event(payload);
    expect(await receiveFinanceProcedureEvent(pool, tenantId, first)).toBe('created');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, first)).toBe('ignored');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(payload))).toBe('relinked');
    const list = await sources(payload.instanceId);
    expect(list).toHaveLength(3);
    expect(list.map((row) => [row.allocation_key, Number(row.total_amount), row.alloc_project_id])).toEqual(
      rows.map((row) => [row.key, row.amount, row.projectId]),
    );

    const third = await app.voucher(cashier, (list[2] as { voucher_id: string }).voucher_id);
    expect(third).toMatchObject({ totalAmount: 3_500_000, counterpartyName: 'Nhà thầu C', allocation: { type: 'PROJECT', projectId: C.id } });
    // Dòng không có nội dung riêng: nội dung theo tiêu đề hồ sơ (Quy trình đã gộp sẵn nội dung chung vào dòng).
    expect(third.content).toBe('Thanh toán nhiều dự án');
    expect(third.source?.allocation).toEqual({ key: rows[2]?.key, index: 3, count: 3, projectId: C.id, projectCode: C.code, projectName: C.name });
    expect(third.source?.siblings?.map((item) => [item.index, item.projectCode, item.amount])).toEqual([
      [1, A.code, 1_000_000],
      [2, B.code, 2_000_000],
      [3, C.code, 3_500_000],
    ]);
    const linked = await outbox((list[1] as { voucher_id: string }).voucher_id);
    expect(linked[0]?.payload.payload).toMatchObject({ allocationKey: rows[1]?.key, allocationCount: 3, amount: 2_000_000 });

    // Tab Tài chính của mỗi dự án chỉ thấy phiếu của dự án đó.
    for (const [index, project] of [A, B, C].entries()) {
      const projectList = await listProjectVouchers(pool, tenantId, project.id);
      const mine = projectList.items.filter((item) => list.some((row) => row.voucher_id === item.id));
      expect(mine.map((item) => item.totalAmount)).toEqual([rows[index]?.amount]);
    }
  });

  it('ghi sổ từng phiếu theo luật cũ; huỷ một phiếu nháp chỉ huỷ phiếu đó (báo cancelled, không trả hồ sơ)', async () => {
    const rows = [allocation(A, 1_000_000, 1), allocation(B, 2_000_000, 2), allocation(C, 3_000_000, 3)];
    const payload = requested(rows);
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const [a, b, c] = (await sources(payload.instanceId)).map((row) => row.voucher_id) as [string, string, string];

    const posted = await post(a);
    expect(posted.status).toBe('APPROVED');
    const postedEvent = (await outbox(a)).find((row) => row.event_type === 'finance.voucher.posted');
    expect(postedEvent?.payload.payload).toMatchObject({ allocationKey: rows[0]?.key, allocationCount: 3, amount: 1_000_000 });
    expect((await byKey(payload.instanceId, rows[1]?.key as string))?.status).toBe('OPEN');

    const cancelled = await app.cancel(cashier, {}, b, 'Dự án B chưa nghiệm thu');
    expect(cancelled.deleted).toBe(true);
    const events = (
      await pool.query(`SELECT event_type, payload FROM integration_schema.outbox_events WHERE aggregate_id=$1 AND event_type IN ('finance.voucher.cancelled','finance.voucher.returned')`, [b])
    ).rows as { event_type: string; payload: { payload: Record<string, unknown> } }[];
    expect(events.map((row) => row.event_type)).toEqual(['finance.voucher.cancelled']);
    expect(events[0]?.payload.payload).toMatchObject({ instanceId: payload.instanceId, allocationKey: rows[1]?.key, allocationCount: 3, wasPosted: false });
    // Phiếu khác không bị đụng.
    expect((await app.voucher(cashier, a)).status).toBe('APPROVED');
    expect((await app.voucher(cashier, c)).status).toBe('DRAFT');
    expect((await byKey(payload.instanceId, rows[2]?.key as string))?.status).toBe('OPEN');
  });

  it('trả hồ sơ: các phiếu nháp anh em cùng chờ; quay lại (bỏ/thêm/sửa dòng) thì cập nhật đúng phiếu, phiếu đã ghi sổ giữ nguyên', async () => {
    const rows = [allocation(A, 1_000_000, 1), allocation(B, 2_000_000, 2), allocation(C, 3_000_000, 3)];
    const payload = requested(rows);
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const [a, b, c] = (await sources(payload.instanceId)).map((row) => row.voucher_id) as [string, string, string];
    await post(a);
    // Đã ghi sổ một phiếu vẫn trả hồ sơ được (luật cũ áp từng phiếu).
    await app.returnSourced(cashier, b, { reason: 'Sai số tiền dự án B' });
    expect((await byKey(payload.instanceId, rows[1]?.key as string))?.status).toBe('RETURNED');
    expect((await byKey(payload.instanceId, rows[2]?.key as string))?.status).toBe('RETURNED');
    expect((await byKey(payload.instanceId, rows[0]?.key as string))?.status).toBe('POSTED');
    expect((await app.voucher(cashier, c)).events.some((item) => item.note?.includes('Hồ sơ bị trả về theo phiếu'))).toBe(true);
    const returned = (await outbox(b)).find((row) => row.event_type === 'finance.voucher.returned');
    expect(returned?.payload.payload).toMatchObject({ allocationKey: rows[1]?.key, allocationCount: 3 });

    // Hồ sơ quay lại lần 2: sửa số tiền B, bỏ C, thêm D.
    const next = [rows[0], { ...(rows[1] as FinanceStepVoucherAllocation), amount: 2_500_000 }, allocation(D, 4_000_000, 3)] as FinanceStepVoucherAllocation[];
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event({ ...payload, activation: 2, allocations: next }))).toBe('created');
    const after = await sources(payload.instanceId);
    expect(after).toHaveLength(4);
    expect(await byKey(payload.instanceId, rows[0]?.key as string)).toMatchObject({ status: 'POSTED', activation: 2, voucher_status: 'APPROVED' });
    expect(await byKey(payload.instanceId, rows[1]?.key as string)).toMatchObject({ status: 'OPEN', activation: 2, total_amount: '2500000.00' });
    expect(await byKey(payload.instanceId, rows[2]?.key as string)).toMatchObject({ status: 'CLOSED', voucher_status: 'CANCELLED' });
    expect(await byKey(payload.instanceId, next[2]?.key as string)).toMatchObject({ status: 'OPEN', activation: 2, alloc_project_id: D.id });
    // Phiếu đã ghi sổ được báo lại posted ở lần kích hoạt mới để Quy trình tính đủ phiếu.
    const reposted = (await outbox(a)).filter((row) => row.event_type === 'finance.voucher.posted');
    expect(reposted.map((row) => row.payload.payload['activation'])).toEqual([1, 2]);
    expect((await app.voucher(cashier, c)).status).toBe('CANCELLED');
  });

  it('huỷ ghi sổ một phiếu: phiếu về nháp, các phiếu anh em sang cùng lần kích hoạt mới', async () => {
    const rows = [allocation(A, 1_000_000, 1), allocation(B, 2_000_000, 2)];
    const payload = requested(rows);
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const [a, b] = (await sources(payload.instanceId)).map((row) => row.voucher_id) as [string, string];
    await post(a);
    await app.unpostSourced(cashier, a, { reason: 'Sai tài khoản' });
    expect(await byKey(payload.instanceId, rows[0]?.key as string)).toMatchObject({ status: 'OPEN', activation: 2, voucher_status: 'DRAFT' });
    expect(await byKey(payload.instanceId, rows[1]?.key as string)).toMatchObject({ status: 'OPEN', activation: 2 });
    const unposted = (await outbox(a)).find((row) => row.event_type === 'finance.voucher.unposted');
    expect(unposted?.payload.payload).toMatchObject({ activation: 1, newActivation: 2, allocationKey: rows[0]?.key, allocationCount: 2 });
    // Cả hai phiếu ghi sổ được ở lần mới.
    await post(a);
    await post(b);
    expect((await app.voucher(cashier, b)).status).toBe('APPROVED');
  });

  it('hồ sơ huỷ hiệu lực: mọi phiếu đã ghi sổ được đảo, phiếu nháp huỷ; reversal-check xét mọi phiếu', async () => {
    const rows = [allocation(A, 1_000_000, 1), allocation(B, 2_000_000, 2), allocation(C, 500_000, 3)];
    const payload = requested(rows);
    await receiveFinanceProcedureEvent(pool, tenantId, event(payload));
    const [a, b, c] = (await sources(payload.instanceId)).map((row) => row.voucher_id) as [string, string, string];
    await post(a);
    await post(b);
    expect(await app.instanceReversalCheck(tenantId, payload.instanceId)).toEqual({ allowed: true });
    const reversed: IntegrationEventEnvelope = {
      id: randomUUID(),
      type: 'procedure.instance.reversed',
      version: 1,
      occurredAt: new Date().toISOString(),
      tenantId,
      source: 'procedure-engine',
      correlationId: payload.instanceId,
      payload: { instanceId: payload.instanceId, instanceCode: payload.instanceCode, sourceType: 'manual', reason: 'Sai', reversedBy: manager.userId },
    };
    expect(await receiveFinanceProcedureEvent(pool, tenantId, reversed)).toBe('applied');
    for (const id of [a, b, c]) expect((await app.voucher(cashier, id)).status).toBe('CANCELLED');
    expect((await sources(payload.instanceId)).every((row) => row.status === 'CLOSED')).toBe(true);
  });

  it('số dòng lớn (50 dự án): 50 phiếu, idempotent, không trùng', async () => {
    const rows = projects.slice(0, 50).map((project, index) => allocation(project, 100_000 * (index + 1), index + 1));
    const payload = requested(rows);
    const started = Date.now();
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(payload))).toBe('created');
    expect(await receiveFinanceProcedureEvent(pool, tenantId, event(payload))).toBe('relinked');
    const list = await sources(payload.instanceId);
    expect(list).toHaveLength(50);
    expect(new Set(list.map((row) => row.alloc_project_id)).size).toBe(50);
    expect(list.reduce((sum, row) => sum + Number(row.total_amount), 0)).toBe(rows.reduce((sum, row) => sum + row.amount, 0));
    expect(Date.now() - started).toBeLessThan(60_000);
  });

  it('payload tách phiếu hỏng (trùng dự án, thiếu khoá) bị từ chối', async () => {
    const dup = requested([allocation(A, 1, 1), allocation(A, 2, 2)]);
    await expect(receiveFinanceProcedureEvent(pool, tenantId, event(dup))).rejects.toThrow('trùng');
    const noKey = requested([{ ...allocation(A, 1, 1), key: '' }]);
    await expect(receiveFinanceProcedureEvent(pool, tenantId, event(noKey))).rejects.toThrow('khoá');
  });
});
