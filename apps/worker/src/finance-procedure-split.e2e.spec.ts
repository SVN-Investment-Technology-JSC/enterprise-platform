import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import { TENANT_CORE_MIGRATIONS, tenantModuleMigrations } from '@enterprise-platform/platform-entitlement';
import type {
  CreateProcedureDefinitionRequest,
  CreateProcedureStepInput,
  ProcedureDefinition,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  FinanceApplication,
  isFinanceProcedureEvent,
  receiveFinanceProcedureEvent,
  type FinanceActor,
} from '@enterprise-platform/module-finance';
import {
  PostgresProcedureStore,
  ProcedureEngineApplication,
  ProcedureFinanceEvents,
  type InitiatorActorResolver,
  type ProcedureActor,
} from '@enterprise-platform/module-procedure-engine';
import type { Pool, PoolClient } from 'pg';

/**
 * Tài chính + Quy trình chạy thật trên CÙNG một DB tenant tạm (như production: mỗi module một schema), nối với nhau
 * đúng như worker: đọc outbox của tenant rồi giao từng sự kiện cho consumer của module kia. Chỉ phần HTTP nội bộ
 * (can-act, reversal-check, capabilities, Workspace) được nối thẳng vào application của bên kia thay vì qua mạng.
 */
const integration = process.env.FINANCE_TEST_ADMIN_URL ? describe : describe.skip;

const PE = 'http://pe.test/api/procedure';
const WS = 'http://ws.test/api/workspace';
const ROOT = resolve(__dirname, '../../..');

type VoucherInput = Parameters<FinanceApplication['updateVoucher']>[2];

integration('Tài chính ↔ Quy trình: hồ sơ nhiều dự án, mỗi dự án một phiếu (PostgreSQL)', () => {
  const databaseName = 'finance_test_' + randomUUID().replace(/-/g, '');
  const tenantId = randomUUID();
  const ACCOUNTANT_POSITION = randomUUID();
  const PROJECT = { id: randomUUID(), code: 'DA001', name: 'Dự án A', status: 'active' };
  const PROJECT_B = { id: randomUUID(), code: 'DA002', name: 'Dự án B', status: 'active' };
  const PROJECT_C = { id: randomUUID(), code: 'DA003', name: 'Dự án C', status: 'active' };
  const ALL_PROJECTS = [PROJECT, PROJECT_B, PROJECT_C];
  const originalFetch = global.fetch;
  let admin: Pool;
  let pool: Pool;
  let finance: FinanceApplication;
  let procedure: ProcedureEngineApplication;
  let financeEvents: ProcedureFinanceEvents;
  let accountId: string;
  let reasonId: string;
  let groupId: string;

  // ---- Người dùng: cùng một userId ở cả hai module ----
  const people = new Map<string, ProcedureActor>();
  const person = (name: string, extra: Partial<ProcedureActor> = {}): ProcedureActor => {
    const userId = randomUUID();
    const actor: ProcedureActor = {
      tenantId,
      userId,
      membershipId: userId,
      displayName: name,
      canDesign: false,
      canPublish: false,
      canCreateInstances: true,
      isOverride: false,
      organizationUnitIds: [],
      positionIds: [],
      ...extra,
    };
    people.set(userId, actor);
    return actor;
  };
  const designer = person('Quản trị quy trình', { canDesign: true, canPublish: true, isOverride: true });
  const requester = person('Người đề nghị');
  const manager = person('Trưởng phòng');
  const accountantA = person('Kế toán A', { positionIds: [ACCOUNTANT_POSITION] });
  const accountantB = person('Kế toán B', { positionIds: [ACCOUNTANT_POSITION] });
  const outsider = person('Kế toán ngoài bước');

  const financeActor = (actor: ProcedureActor, permissions: string[]): FinanceActor => ({
    tenantId,
    userId: actor.userId,
    displayName: actor.displayName,
    permissions,
  });
  const financeManager = financeActor(designer, ['finance.manage']);
  const SOURCE = ['finance.payment.approve', 'finance.payment.delete', 'finance.voucher.source.process', 'finance.voucher.source.unpost'];
  const cashierA = financeActor(accountantA, SOURCE);
  const cashierB = financeActor(accountantB, SOURCE);
  const cashierOutside = financeActor(outsider, ['finance.payment.approve']);

  /** Sơ đồ tổ chức giả: Quy trình đọc chức danh hiện tại của người được hỏi. */
  const organization: InitiatorActorResolver = { resolve: async (_tenant, userId) => people.get(userId) ?? null };

  // ---- HTTP nội bộ: Tài chính hỏi Quy trình (can-act) và Workspace (dự án) ----
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(PE)) {
      const canAct = /^\/v1\/internal\/instances\/([^/]+)\/steps\/([^/]+)\/can-act$/.exec(url.slice(PE.length));
      if (canAct && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { userId: string; activation: number };
        return json(await procedure.canActOnFinanceStepForService(tenantId, canAct[1], canAct[2], body));
      }
      const unpost = /^\/v1\/internal\/instances\/([^/]+)\/steps\/([^/?]+)\/unpost-check\?activation=(\d+)$/.exec(url.slice(PE.length));
      if (unpost) return json(await procedure.checkFinanceUnpostForService(tenantId, unpost[1] as string, unpost[2] as string, Number(unpost[3])));
      return json({}, 404);
    }
    if (url.startsWith(WS)) {
      const found = ALL_PROJECTS.find((project) => url.slice(WS.length) === `/v1/internal/projects/${project.id}`);
      if (found) return json(found);
      return json({}, 404);
    }
    return originalFetch(input as string, init);
  });

  // ---- Relay outbox → consumer, như worker ----
  async function relay(): Promise<void> {
    for (let round = 0; round < 20; round += 1) {
      const rows = (
        await pool.query(
          `UPDATE integration_schema.outbox_events SET published_at = now() WHERE published_at IS NULL RETURNING payload, occurred_at`,
        )
      ).rows as { payload: IntegrationEventEnvelope; occurred_at: Date }[];
      if (!rows.length) return;
      rows.sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime());
      for (const { payload: envelope } of rows) {
        if (isFinanceProcedureEvent(envelope)) await receiveFinanceProcedureEvent(pool, tenantId, envelope);
        else if (envelope.type.startsWith('finance.voucher.')) await financeEvents.handle(tenantId, envelope.type, envelope.payload);
      }
    }
    throw new Error('Outbox không dừng sau 20 lượt relay.');
  }

  // ---- Định nghĩa: Lập đề nghị → Trưởng phòng duyệt → Chi tiền (bước Tài chính, giao cho chức danh Kế toán) ----
  const step = (key: string, order: number, name: string, assignments: CreateProcedureStepInput['assignments'], extra: Partial<CreateProcedureStepInput> = {}) =>
    ({ key, order, name, assignments, ...extra }) as CreateProcedureStepInput;
  const definitionInput = (): CreateProcedureDefinitionRequest => ({
    code: 'DE-NGHI-TT-NHIEU',
    name: 'Đề nghị thanh toán',
    kind: 'process',
    category: 'finance',
    attributes: [{ id: '', code: 'so_tien', name: 'Số tiền đề nghị', type: 'money', required: true }],
    steps: [
      step('DE_NGHI', 1, 'Lập đề nghị', [{ role: 'S', subjectType: 'user', subjectId: requester.userId, subjectLabel: requester.displayName }], {
        attributes: [
          { id: '', code: 'nguoi_nop_nhan', name: 'Người nhận', type: 'text', required: false },
          { id: '', code: 'noi_dung', name: 'Nội dung', type: 'text', required: false },
        ],
      }),
      step('DUYET', 2, 'Trưởng phòng duyệt', [{ role: 'A', subjectType: 'user', subjectId: manager.userId, subjectLabel: manager.displayName }]),
      step('CHI_TIEN', 3, 'Chi tiền', [{ role: 'R', subjectType: 'position', subjectId: ACCOUNTANT_POSITION, subjectLabel: 'Kế toán thanh toán' }], {
        integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT', returnToStepId: 'DE_NGHI', splitByProject: true },
      }),
    ],
  });
  let definition: ProcedureDefinition;
  const stepId = (key: string) => definition.steps.find((item) => item.key === key)?.id ?? '';
  const current = (instance: ProcedureInstance) => instance.steps.find((item) => item.id === instance.currentStepId);

  /** Mở hồ sơ 3 dự án, người lập nộp, trưởng phòng duyệt, relay → Tài chính đã tạo 3 phiếu. */
  async function requestSplit(amounts: readonly number[] = [1_000_000, 2_000_000, 3_000_000]) {
    const started = await procedure.startInstance(requester, {
      definitionId: definition.id,
      title: 'Thanh toán vật tư ba dự án',
      idempotencyKey: randomUUID(),
      projectAllocations: amounts.map((amount, index) => ({
        projectId: (ALL_PROJECTS[index] as typeof PROJECT).id,
        projectCode: (ALL_PROJECTS[index] as typeof PROJECT).code,
        projectName: (ALL_PROJECTS[index] as typeof PROJECT).name,
        amount,
      })),
    });
    await procedure.applyAction(requester, started.id, {
      action: 'complete',
      idempotencyKey: randomUUID(),
      attributeValues: {
        [`step:${stepId('DE_NGHI')}:nguoi_nop_nhan`]: { type: 'text', value: 'Công ty Vật tư' },
        [`step:${stepId('DE_NGHI')}:noi_dung`]: { type: 'text', value: 'Vật tư tháng 12' },
      },
    });
    await procedure.applyAction(manager, started.id, { action: 'approve', idempotencyKey: randomUUID() });
    await relay();
    const vouchers = (
      await pool.query(`SELECT voucher_id, allocation_key FROM finance_schema.voucher_sources WHERE instance_id=$1 ORDER BY created_at`, [started.id])
    ).rows.map((row) => String(row.voucher_id));
    return { instanceId: started.id, vouchers, keys: started.projectAllocations?.map((item) => item.key) ?? [] };
  }

  const instance = (id: string) => procedure.getInstance(designer, id);
  const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  const accountantInput = (over: Partial<VoucherInput> = {}): VoucherInput =>
    ({
      kind: 'PAYMENT',
      voucherDate: today(),
      postingDate: today(),
      content: 'Client cố sửa nội dung',
      reasonId,
      accountId,
      counterpartyGroupId: groupId,
      lines: [{ description: 'Client cố sửa dòng', quantity: 1, unitAmount: 1, total: 1 }],
      ...over,
    }) as VoucherInput;
  /** Kế toán nhập phần kế toán (giữ số tiền, dự án của phiếu) rồi ghi sổ. */
  const postVoucher = async (cashier: FinanceActor, voucherId: string) => {
    const voucher = await finance.voucher(cashier, voucherId);
    await finance.updateVoucher(
      cashier,
      voucherId,
      accountantInput({
        content: voucher.content,
        lines: [{ description: voucher.content, quantity: 1, unitAmount: voucher.totalAmount, total: voucher.totalAmount }],
        allocation: { type: 'PROJECT', projectId: voucher.allocation?.projectId as string },
        revision: voucher.revision,
      } as Partial<VoucherInput>),
    );
    return finance.postSourced(cashier, voucherId, {});
  };
  const balance = async () => Number((await finance.account(financeManager, accountId)).balance);
  const errorCode = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: { code?: string }) => error.code ?? String(error));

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
    pool = createPostgresPool(url.toString());
    // Đúng thứ tự như migrator: integration, core (Quy trình đọc sơ đồ tổ chức của core), rồi từng module.
    await pool.query(await readFile(resolve(ROOT, 'migrations/tenant/0001-integration.sql'), 'utf8'));
    for (const migration of [...TENANT_CORE_MIGRATIONS, ...tenantModuleMigrations('procedure-engine'), ...tenantModuleMigrations('finance')])
      await pool.query(await readFile(resolve(ROOT, 'migrations', migration.path), 'utf8'));
    // Pha 2 (chưa đăng ký cho migrator, xem docs/thanh-toan-nhieu-du-an.md): áp tay như lúc deploy bước 2.
    await pool.query(await readFile(resolve(ROOT, 'migrations/tenant/finance/0017-voucher-sources-drop-instance-unique.sql'), 'utf8'));

    const database = {
      pool: async () => pool,
      transaction: async <T>(_tenant: string, work: (client: PoolClient) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work(client);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      },
    };
    const storage = {
      createUploadUrl: async () => 'https://storage.test/upload',
      createDownloadUrl: async () => 'https://storage.test/download',
      objectMetadata: async () => ({ sizeBytes: 1, contentType: 'application/pdf' }),
    };
    finance = new FinanceApplication(database as never, storage);

    const store = new PostgresProcedureStore({ require: () => ({ tenantId }) } as never, { forTenant: async () => pool } as never);
    procedure = new ProcedureEngineApplication(
      store,
      { now: () => new Date() },
      { next: () => randomUUID() },
      undefined,
      undefined,
      undefined,
      organization,
      {
        check: async () => ({ allowed: false, reason: 'Không có nguồn khác trong test.' }),
        checkFinanceStep: (tenant, instanceId) => finance.instanceReversalCheck(tenant, instanceId),
      },
      { capabilities: async (tenant: string) => finance.integrationCapabilities(tenant) },
    );
    financeEvents = new ProcedureFinanceEvents(procedure);

    accountId = (
      await finance.saveAccount(financeManager, null, {
        code: 'VCB',
        name: 'Vietcombank',
        accountType: 'BANK',
        bankName: 'VCB',
        accountNumber: '0011',
        openingBalance: 100_000_000,
        openingDate: '2026-01-01',
      })
    ).id;
    reasonId = (await finance.saveReason(financeManager, null, { kind: 'PAYMENT', code: 'TT', name: 'Thanh toán nhà cung cấp' })).id;
    groupId = (await finance.catalogs(financeManager, false)).counterpartyGroups[0].id;

    const draft = await procedure.createDefinition(designer, definitionInput());
    definition = await procedure.publishDefinition(designer, draft.id);
  }, 120_000);

  afterAll(async () => {
    global.fetch = originalFetch;
    if (!/^finance_test_[a-f0-9]{32}$/.test(databaseName)) throw new Error('Invalid test database');
    // pool.end() resolve trước khi socket đóng hẳn: chờ đủ 'remove' rồi mới DROP ... FORCE (xem dropTestDatabase của module-finance).
    if (pool) {
      pool.on('error', () => undefined);
      let pending = pool.totalCount;
      const closed = new Promise<void>((done) => (pending ? pool.on('remove', () => (pending -= 1) <= 0 && done()) : done()));
      await pool.end();
      await Promise.race([closed, new Promise((done) => setTimeout(done, 5_000).unref())]);
    }
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);


  it('a) 3 dự án → 3 phiếu đúng dự án/số tiền; ghi sổ 2/3 bước vẫn chờ; đủ 3 thì hồ sơ hoàn tất', async () => {
    const { instanceId, vouchers } = await requestSplit();
    expect(vouchers).toHaveLength(3);
    const drafts = await Promise.all(vouchers.map((id) => finance.voucher(cashierA, id)));
    expect(drafts.map((item) => [item.totalAmount, item.allocation?.projectId, item.counterpartyName])).toEqual([
      [1_000_000, PROJECT.id, 'Công ty Vật tư'],
      [2_000_000, PROJECT_B.id, 'Công ty Vật tư'],
      [3_000_000, PROJECT_C.id, 'Công ty Vật tư'],
    ]);
    expect(drafts[1]?.source?.allocation).toMatchObject({ index: 2, count: 3, projectCode: 'DA002' });
    const step = (await instance(instanceId)).steps.find((item) => item.key === 'CHI_TIEN');
    expect(step?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['linked', 'linked', 'linked']);
    expect((await instance(instanceId)).attributeValues?.['process:so_tien']?.value).toEqual({ type: 'money', value: 6_000_000 });

    const before = await balance();
    await postVoucher(cashierA, vouchers[0] as string);
    await postVoucher(cashierB, vouchers[1] as string);
    await relay();
    let after = await instance(instanceId);
    expect(after.status).toBe('running');
    expect(after.steps.find((item) => item.key === 'CHI_TIEN')?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['posted', 'posted', 'linked']);
    await postVoucher(cashierA, vouchers[2] as string);
    await relay();
    after = await instance(instanceId);
    expect(after.status).toBe('completed');
    expect(await balance()).toBe(before - 6_000_000);
  });

  it('b) huỷ một phiếu: không trả hồ sơ, phiếu khác giữ nguyên; các phiếu còn lại ghi sổ đủ thì hồ sơ hoàn tất', async () => {
    const { instanceId, vouchers } = await requestSplit();
    await postVoucher(cashierA, vouchers[0] as string);
    await finance.cancel(cashierA, {}, vouchers[1] as string, 'Dự án B chưa nghiệm thu');
    await relay();
    let after = await instance(instanceId);
    expect(after.status).toBe('running');
    expect(current(after)?.key).toBe('CHI_TIEN');
    expect(after.steps.find((item) => item.key === 'CHI_TIEN')?.financeVoucher?.vouchers?.map((item) => item.state)).toEqual(['posted', 'cancelled', 'linked']);
    expect((await finance.voucher(cashierA, vouchers[2] as string)).status).toBe('DRAFT');
    await postVoucher(cashierA, vouchers[2] as string);
    await relay();
    after = await instance(instanceId);
    expect(after.status).toBe('completed');
  });

  it('c) trả hồ sơ (luật cũ) → sửa phân bổ → quay lại: phiếu đã ghi sổ giữ, phiếu nháp cập nhật đúng số tiền, ghi sổ đủ thì xong', async () => {
    const { instanceId, vouchers, keys } = await requestSplit();
    await postVoucher(cashierA, vouchers[0] as string);
    await finance.returnSourced(cashierA, vouchers[1] as string, { reason: 'Sai số tiền dự án B' });
    await relay();
    expect(current(await instance(instanceId))?.key).toBe('DE_NGHI');
    const allocations = (await instance(instanceId)).projectAllocations ?? [];
    await procedure.saveProjectAllocations(requester, instanceId, {
      allocations: allocations.map((item) => (item.key === keys[1] ? { ...item, amount: 2_500_000 } : item)),
      idempotencyKey: randomUUID(),
    });
    await procedure.applyAction(requester, instanceId, { action: 'complete', idempotencyKey: randomUUID() });
    await procedure.applyAction(manager, instanceId, { action: 'approve', idempotencyKey: randomUUID() });
    await relay();
    expect((await finance.voucher(cashierA, vouchers[1] as string)).totalAmount).toBe(2_500_000);
    expect((await finance.voucher(cashierA, vouchers[0] as string)).status).toBe('APPROVED');
    expect(
      Number((await pool.query(`SELECT count(*) FROM finance_schema.voucher_sources WHERE instance_id=$1`, [instanceId])).rows[0].count),
    ).toBe(3);
    await postVoucher(cashierA, vouchers[1] as string);
    await postVoucher(cashierA, vouchers[2] as string);
    await relay();
    expect((await instance(instanceId)).status).toBe('completed');
  });

  it('d) huỷ ghi sổ một phiếu khi bước còn chờ: hồ sơ ở nguyên bước Tài chính, ghi sổ lại được rồi hoàn tất', async () => {
    const { instanceId, vouchers } = await requestSplit([1_000_000, 2_000_000]);
    await postVoucher(cashierA, vouchers[0] as string);
    await relay();
    await finance.unpostSourced(cashierA, vouchers[0] as string, { reason: 'Sai tài khoản chi' });
    await relay();
    const after = await instance(instanceId);
    expect(after.status).toBe('running');
    expect(after.steps.find((item) => item.key === 'CHI_TIEN')?.financeVoucher).toMatchObject({ activation: 2 });
    await postVoucher(cashierA, vouchers[0] as string);
    await postVoucher(cashierA, vouchers[1] as string);
    await relay();
    expect((await instance(instanceId)).status).toBe('completed');
  });
});
