import { randomUUID } from 'node:crypto';
import { DEFAULT_CONTRACT_PROCESS_SETTINGS } from '@enterprise-platform/contracts-crm';
import { createCrmTestDatabase, crmIntegrationEnabled, type CrmTestDatabaseHandle } from './crm-test-support.js';
import { CONTRACT_PROCESS_SETTING_KEY, PostgresContractProcessStore } from './infrastructure/postgres-contract-process.store.js';
import { PostgresContractStore } from './infrastructure/postgres-contract.store.js';

const integration = crmIntegrationEnabled() ? describe : describe.skip;

integration('Bán hàng: bước chuẩn bị hợp đồng và người ký (PostgreSQL)', () => {
  let handle: CrmTestDatabaseHandle;
  let store: PostgresContractProcessStore;
  let contracts: PostgresContractStore;
  const tenantId = randomUUID();
  const user = randomUUID();
  const scope = { kind: 'all' as const };

  beforeAll(async () => {
    handle = await createCrmTestDatabase();
    store = new PostgresContractProcessStore(handle.database);
    contracts = new PostgresContractStore(handle.database);
  }, 120_000);

  afterAll(async () => {
    await handle?.drop();
  }, 60_000);

  async function newContract(): Promise<string> {
    const customer = (
      await handle.pool.query<{ id: string }>(
        `INSERT INTO crm_schema.customers (code, name, owner_user_id) VALUES ($1, 'Khách', $2) RETURNING id`,
        [`KH${Math.floor(Math.random() * 1e9)}`, user],
      )
    ).rows[0].id;
    return contracts.createContract(
      tenantId,
      {
        type: 'SALE',
        customerId: customer,
        title: 'HĐ',
        signedDate: null,
        validFrom: '2026-01-01',
        validTo: null,
        value: 0,
        warrantyMonths: null,
        warehouseCode: null,
        ownerUserId: user,
        note: null,
      },
      [],
      user,
    );
  }

  const done = (contractId: string, stepId: string, revision = 1) =>
    store.complete(tenantId, contractId, { stepId, stepName: `Bước ${stepId}`, note: 'ghi chú', actorId: user, revision, allowedStatuses: ['DRAFT'] });

  it('cấu hình: chưa lưu là undefined, lưu rồi đọc lại, hỏng thì mặc định', async () => {
    await expect(store.settings(tenantId)).resolves.toBeUndefined();
    await store.saveSettings(tenantId, { steps: [], signerMode: 'OPTIONAL' }, user);
    await expect(store.settings(tenantId)).resolves.toEqual({ steps: [], signerMode: 'OPTIONAL' });
    await handle.pool.query(`UPDATE crm_schema.settings SET value = '"hỏng"'::jsonb WHERE key = $1`, [CONTRACT_PROCESS_SETTING_KEY]);
    await expect(store.settings(tenantId)).resolves.toEqual(DEFAULT_CONTRACT_PROCESS_SETTINGS);
    const types = await handle.pool.query<{ id: string }>(`SELECT id FROM crm_schema.document_types LIMIT 1`);
    await expect(store.documentTypeNames(tenantId, [types.rows[0].id, randomUUID()])).resolves.toHaveProperty('size', 1);
  });

  it('đánh dấu xong, mở lại, ghi lịch sử', async () => {
    const id = await newContract();
    await done(id, 'a');
    await expect(done(id, 'a')).rejects.toMatchObject({ code: 'STEP_ALREADY_DONE' });
    await expect(done(id, 'b', 9)).rejects.toMatchObject({ code: 'STALE_VERSION' });
    await expect(store.completions(tenantId, id)).resolves.toEqual([expect.objectContaining({ stepId: 'a', note: 'ghi chú', doneBy: user })]);
    await expect(store.uploadedDocumentTypes(tenantId, id)).resolves.toEqual([]);
    const reopen = { stepId: 'a', stepName: 'Bước a', reason: 'Sai mẫu', actorId: user, allowedStatuses: ['DRAFT' as const], blockWhilePending: true };
    await store.reopen(tenantId, id, reopen);
    await expect(store.reopen(tenantId, id, reopen)).rejects.toMatchObject({ code: 'STEP_NOT_DONE' });
    const history = (await contracts.getContract(tenantId, scope, id))?.history ?? [];
    expect(history.map((entry) => [entry.action, entry.reason])).toEqual(
      expect.arrayContaining([
        ['step-complete', 'Bước a: ghi chú'],
        ['step-reopen', 'Bước a: Sai mẫu'],
      ]),
    );
  });

  it('sửa đợt thanh toán xoá bước phải làm lại; xác nhận kiểm lại bước và lưu người ký', async () => {
    const id = await newContract();
    await done(id, 'a');
    await done(id, 'b');
    await contracts.savePaymentTerms(tenantId, id, 1, [], user, [], ['a']);
    await expect(store.completions(tenantId, id)).resolves.toEqual([expect.objectContaining({ stepId: 'b' })]);
    const extra = { signer: { name: 'Người A', title: 'Phó GĐ', authorization: 'UQ 12' }, requiredSteps: [{ stepId: 'a', name: 'Bước a' }] };
    await expect(contracts.confirm(tenantId, id, 2, null, user, '2026-10-01', extra)).rejects.toMatchObject({ code: 'CONTRACT_STEPS_PENDING' });
    await expect(contracts.getContract(tenantId, scope, id)).resolves.toMatchObject({ status: 'DRAFT', signer: null });
    await done(id, 'a', 2);
    await contracts.confirm(tenantId, id, 2, null, user, '2026-10-01', extra);
    await expect(contracts.getContract(tenantId, scope, id)).resolves.toMatchObject({ status: 'ACTIVE', signer: extra.signer });
    await expect(done(id, 'c', 3)).rejects.toMatchObject({ code: 'INVALID_CONTRACT_TRANSITION' });
  });
});
