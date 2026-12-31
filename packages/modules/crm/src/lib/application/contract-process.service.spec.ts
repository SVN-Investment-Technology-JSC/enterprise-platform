import {
  CRM_NO_CAPABILITIES,
  type ContractDetail,
  type ContractProcessSettings,
  type ContractProcessStep,
  type ObjectApprovalInfo,
} from '@enterprise-platform/contracts-crm';
import type { ContractStepCompletion } from '../domain/contract-process.js';
import type { ContractProcessStore } from './contract-process-store.port.js';
import { ContractProcessService } from './contract-process.service.js';
import type { ContractStore } from './contract-store.port.js';
import { ContractService } from './contract.service.js';
import type { CrmActor } from './crm-actor.js';
import { everythingScopes } from './data-scope.js';
import type { ObjectApprovalService } from './object-approval.service.js';

const TENANT = 't1';
const ID = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const UNIT = '77777777-7777-4777-8777-777777777777';
const DOC_TYPE = '88888888-8888-4888-8888-888888888888';

const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({
  ...CRM_NO_CAPABILITIES,
  tenantId: TENANT,
  userId: USER,
  displayName: 'Pháp chế',
  canWriteContract: true,
  ...extra,
});
const reader = () => actor({ canWriteContract: false });

const step = (id: string, extra: Partial<ContractProcessStep> = {}): ContractProcessStep => ({
  id,
  name: `Bước ${id}`,
  description: null,
  gate: 'CONFIRM',
  requireDocument: false,
  documentTypeId: null,
  requireNote: false,
  resetOnEdit: false,
  contractTypes: [],
  assignees: [],
  active: true,
  ...extra,
});

const completion = (stepId: string): ContractStepCompletion => ({
  stepId,
  stepName: `Bước ${stepId}`,
  note: null,
  doneBy: USER,
  doneAt: '2026-10-01T00:00:00.000Z',
});

function contract(extra: Partial<ContractDetail> = {}): ContractDetail {
  return {
    id: ID,
    code: 'HD2600001',
    type: 'SALE',
    title: 'Hợp đồng A',
    customerId: 'c',
    customerCode: 'KH1',
    customerName: 'Khách A',
    status: 'DRAFT',
    validFrom: '2026-01-01',
    validTo: null,
    value: 0,
    ownerUserId: USER,
    quoteId: null,
    quoteCode: null,
    updatedAt: '',
    signedDate: null,
    warrantyMonths: null,
    warehouseCode: null,
    note: null,
    revision: 3,
    lines: [],
    paymentTerms: [],
    reservation: null,
    orders: [],
    history: [],
    createdAt: '',
    ...extra,
  };
}

interface Options {
  settings?: ContractProcessSettings;
  completions?: ContractStepCompletion[];
  uploaded?: (string | null)[];
  detail?: ContractDetail;
  approval?: Partial<ObjectApprovalInfo>;
  nodes?: readonly string[] | 'down';
}

function setup(options: Options = {}) {
  const store = {
    settings: jest.fn().mockResolvedValue(options.settings),
    saveSettings: jest.fn(),
    documentTypeNames: jest.fn().mockResolvedValue(new Map([[DOC_TYPE, 'Hợp đồng mẫu']])),
    completions: jest.fn().mockResolvedValue(options.completions ?? []),
    uploadedDocumentTypes: jest.fn().mockResolvedValue(options.uploaded ?? []),
    complete: jest.fn(),
    reopen: jest.fn(),
  } satisfies jest.Mocked<ContractProcessStore>;
  const organization = {
    structure: jest.fn(async () => {
      if (options.nodes === 'down') throw new Error('down');
      return { units: [], positions: [], memberUnits: new Map(), memberNodes: new Map([[USER, options.nodes ?? []]]) };
    }),
  };
  const contracts = {
    getContract: jest.fn().mockResolvedValue(options.detail ?? contract()),
    confirm: jest.fn(),
    updateContract: jest.fn(),
    savePaymentTerms: jest.fn(),
  };
  const approvals = {
    info: jest.fn().mockResolvedValue(options.approval ?? null),
    onEdit: jest.fn(),
    submit: jest.fn(),
    assertConfirmable: jest.fn(),
  };
  const process = new ContractProcessService(store, organization);
  const service = new ContractService(
    contracts as unknown as ContractStore,
    { getCustomer: jest.fn() },
    { materials: async () => new Map(), search: async () => [] },
    everythingScopes(),
    { dispatch: jest.fn() },
    () => new Date('2026-10-27T03:00:00Z'),
    undefined,
    approvals as unknown as ObjectApprovalService,
    process,
  );
  return { store, organization, contracts, approvals, process, service };
}

const config = (steps: ContractProcessStep[], signerMode: ContractProcessSettings['signerMode'] = 'OFF') => ({ steps, signerMode });

describe('bước chuẩn bị hợp đồng', () => {
  it('công ty chưa cấu hình: như cũ, chỉ đọc cấu hình', async () => {
    const { store, organization, contracts, approvals, service } = setup();
    const detail = await service.view(actor(), ID);
    expect(detail).toMatchObject({ processSteps: [], signerMode: 'OFF' });
    await service.submitApproval(actor(), ID);
    await service.confirm(actor(), ID, { revision: 3, signer: { name: 'A' } });
    expect(approvals.submit).toHaveBeenCalled();
    expect(contracts.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-27');
    await service.savePaymentTerms(actor(), ID, { revision: 3, terms: [] });
    expect(contracts.savePaymentTerms).toHaveBeenCalledWith(TENANT, ID, 3, [], USER, []);
    expect(store.completions).not.toHaveBeenCalled();
    expect(store.uploadedDocumentTypes).not.toHaveBeenCalled();
    expect(organization.structure).not.toHaveBeenCalled();
  });

  it('chỉ lấy bước đang bật, đúng loại; bước đã xong bị bỏ khỏi cấu hình vẫn hiện, không chặn', async () => {
    const { service } = setup({
      settings: config([step('a'), step('tat', { active: false }), step('khac', { contractTypes: ['FRAMEWORK'] })]),
      completions: [completion('a'), completion('tat')],
    });
    const detail = await service.view(actor(), ID);
    expect(detail.processSteps?.map((item) => [item.stepId, item.gate, item.done, item.canReopen])).toEqual([
      ['a', 'CONFIRM', true, true],
      ['tat', 'NONE', true, false],
    ]);
  });

  it('chặn trình duyệt theo bước SUBMIT, chặn xác nhận theo cả SUBMIT và CONFIRM', async () => {
    const pending = setup({ settings: config([step('a', { gate: 'SUBMIT' }), step('b'), step('c', { gate: 'NONE' })]) });
    await expect(pending.service.submitApproval(actor(), ID)).rejects.toMatchObject({
      code: 'CONTRACT_STEPS_PENDING',
      message: expect.stringContaining('"Bước a"'),
    });
    await expect(pending.service.confirm(actor(), ID, { revision: 3 })).rejects.toMatchObject({
      code: 'CONTRACT_STEPS_PENDING',
      details: { steps: ['a', 'b'] },
    });
    expect(pending.approvals.submit).not.toHaveBeenCalled();
    expect(pending.contracts.confirm).not.toHaveBeenCalled();

    const done = setup({
      settings: config([step('a', { gate: 'SUBMIT' }), step('b'), step('c', { gate: 'NONE' })]),
      completions: [completion('a'), completion('b')],
    });
    await done.service.confirm(actor(), ID, { revision: 3 });
    expect(done.contracts.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-27', {
      signer: null,
      requiredSteps: [expect.objectContaining({ stepId: 'a' }), expect.objectContaining({ stepId: 'b' })],
    });
  });

  it('người ký bắt buộc: thiếu tên 400, đủ tên thì ghi cùng xác nhận', async () => {
    const { contracts, service } = setup({ settings: config([], 'REQUIRED') });
    await expect(service.confirm(actor(), ID, { revision: 3 })).rejects.toMatchObject({ code: 'SIGNER_REQUIRED' });
    await service.confirm(actor(), ID, { revision: 3, signer: { name: 'Người A', title: 'Phó GĐ' } });
    expect(contracts.confirm).toHaveBeenCalledWith(TENANT, ID, 3, null, USER, '2026-10-27', {
      signer: { name: 'Người A', title: 'Phó GĐ', authorization: null },
      requiredSteps: [],
    });
  });

  it('bước không giao ai: cần quyền ghi hợp đồng', async () => {
    const { store, service } = setup({ settings: config([step('a')]) });
    await expect(service.completeStep(reader(), ID, 'a', {})).rejects.toMatchObject({ statusCode: 403 });
    await service.completeStep(actor(), ID, 'a', { note: ' ok ' });
    expect(store.complete).toHaveBeenCalledWith(TENANT, ID, {
      stepId: 'a',
      stepName: 'Bước a',
      note: 'ok',
      actorId: USER,
      revision: 3,
      allowedStatuses: ['DRAFT'],
    });
  });

  it('bước giao đơn vị: người thuộc đơn vị làm được dù không có quyền ghi; người khác kể cả có quyền ghi thì không', async () => {
    const steps = [step('a', { assignees: [{ type: 'unit', id: UNIT, label: 'Kế toán' }] })];
    const member = setup({ settings: config(steps), nodes: [UNIT] });
    expect((await member.service.view(reader(), ID)).processSteps?.[0].canComplete).toBe(true);
    await member.service.completeStep(reader(), ID, 'a', {});
    expect(member.store.complete).toHaveBeenCalled();

    const outsider = setup({ settings: config(steps) });
    await expect(outsider.service.completeStep(actor(), ID, 'a', {})).rejects.toMatchObject({ statusCode: 403 });
    await outsider.service.completeStep(actor({ isTenantAdmin: true }), ID, 'a', {});
    expect(outsider.store.complete).toHaveBeenCalledTimes(1);

    const down = setup({ settings: config(steps), nodes: 'down' });
    expect((await down.service.view(reader(), ID)).processSteps?.[0].canComplete).toBe(false);
    await expect(down.service.completeStep(reader(), ID, 'a', {})).rejects.toMatchObject({
      statusCode: 403,
      message: expect.stringContaining('sơ đồ tổ chức'),
    });
    expect(down.store.complete).not.toHaveBeenCalled();
  });

  it('điều kiện: tài liệu đúng loại, ghi chú, chưa làm xong, trạng thái hợp đồng', async () => {
    const needs = [step('a', { requireDocument: true, documentTypeId: DOC_TYPE }), step('n', { requireNote: true })];
    const missing = setup({ settings: config(needs), uploaded: [null] });
    const view = await missing.service.view(actor(), ID);
    expect(view.processSteps?.[0]).toMatchObject({ documentTypeName: 'Hợp đồng mẫu', blocker: expect.stringContaining('Hợp đồng mẫu') });
    await expect(missing.service.completeStep(actor(), ID, 'a', {})).rejects.toMatchObject({ code: 'STEP_BLOCKED' });
    await expect(missing.service.completeStep(actor(), ID, 'n', {})).rejects.toMatchObject({ code: 'NOTE_REQUIRED' });

    const uploaded = setup({ settings: config(needs), uploaded: [DOC_TYPE], completions: [completion('n')] });
    await uploaded.service.completeStep(actor(), ID, 'a', {});
    expect(uploaded.store.complete).toHaveBeenCalled();
    await expect(uploaded.service.completeStep(actor(), ID, 'n', {})).rejects.toMatchObject({ code: 'STEP_ALREADY_DONE' });

    const active = setup({ settings: config([step('a'), step('theo-doi', { gate: 'NONE' })]), detail: contract({ status: 'ACTIVE' }) });
    await expect(active.service.completeStep(actor(), ID, 'a', {})).rejects.toMatchObject({ code: 'INVALID_CONTRACT_TRANSITION' });
    await active.service.completeStep(actor(), ID, 'theo-doi', {});
    expect(active.store.complete).toHaveBeenCalledWith(TENANT, ID, expect.objectContaining({ allowedStatuses: ['DRAFT', 'ACTIVE'] }));
  });

  it('mở lại: phải có lý do; đang chờ duyệt thì chặn; bước SUBMIT làm lần duyệt hết hiệu lực', async () => {
    const options = { settings: config([step('s', { gate: 'SUBMIT' }), step('c')]), completions: [completion('s'), completion('c')] };
    const approved = setup({ ...options, approval: { status: 'APPROVED' } });
    await expect(approved.service.reopenStep(actor(), ID, 's', {})).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    expect(approved.approvals.onEdit).not.toHaveBeenCalled();
    await approved.service.reopenStep(actor(), ID, 'c', { reason: 'Sai mẫu' });
    expect(approved.approvals.onEdit).not.toHaveBeenCalled();
    await approved.service.reopenStep(actor(), ID, 's', { reason: 'Sai mẫu' });
    expect(approved.approvals.onEdit).toHaveBeenCalledWith(TENANT, 'CONTRACT', ID);
    expect(approved.store.reopen).toHaveBeenLastCalledWith(TENANT, ID, expect.objectContaining({ stepId: 's', reason: 'Sai mẫu' }));
    await expect(approved.service.reopenStep(reader(), ID, 's', { reason: 'x' })).rejects.toMatchObject({ statusCode: 403 });

    const pending = setup({ ...options, approval: { status: 'PENDING' } });
    expect((await pending.service.view(actor(), ID)).processSteps?.every((item) => !item.canReopen)).toBe(true);
    await expect(pending.service.reopenStep(actor(), ID, 'c', { reason: 'x' })).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    expect(pending.store.reopen).not.toHaveBeenCalled();
  });

  it('sửa hợp đồng Nháp: chuyển các bước resetOnEdit xuống lần ghi', async () => {
    const { contracts, service } = setup({ settings: config([step('a', { resetOnEdit: true }), step('b')]) });
    await service.savePaymentTerms(actor(), ID, { revision: 3, terms: [] });
    expect(contracts.savePaymentTerms).toHaveBeenCalledWith(TENANT, ID, 3, [], USER, [], ['a']);
    await service.update(actor(), ID, { revision: 3, title: 'Mới' });
    expect(contracts.updateContract.mock.calls[0][8]).toEqual(['a']);
  });

  it('cấu hình: chỉ quản trị bán hàng ghi; loại tài liệu phải có thật; chưa lưu thì trả mặc định', async () => {
    const { store, process } = setup();
    await expect(process.settings(reader())).resolves.toEqual({ steps: [], signerMode: 'OFF' });
    await expect(process.saveSettings(actor(), config([]))).rejects.toMatchObject({ statusCode: 403 });
    const manager = actor({ canManage: true });
    await expect(
      process.saveSettings(manager, config([step('a', { requireDocument: true, documentTypeId: UNIT })])),
    ).rejects.toMatchObject({ code: 'UNKNOWN_DOCUMENT_TYPE' });
    expect(store.saveSettings).not.toHaveBeenCalled();
    await process.saveSettings(manager, config([step('a', { requireDocument: true, documentTypeId: DOC_TYPE })]));
    expect(store.saveSettings).toHaveBeenCalled();
  });
});
