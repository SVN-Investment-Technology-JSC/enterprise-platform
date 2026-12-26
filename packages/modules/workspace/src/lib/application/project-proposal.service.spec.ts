import { WorkspaceError } from '../domain/workspace.error.js';
import type { CrmContractRecord, CrmContractSource, ProposalModel } from './project-proposal.port.js';
import { ProjectProposalService } from './project-proposal.service.js';
import type { WorkspaceActor } from './workspace.application.js';

const TENANT = 'tenant-1';
const CRM_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'token-1';

const actor = (extra: Partial<WorkspaceActor> = {}): WorkspaceActor =>
  ({
    tenantId: TENANT,
    userId: 'user-1',
    displayName: 'Người dùng',
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canCreateProjects: true,
    canWriteCustomers: true,
    canReadFinance: true,
    ...extra,
  }) as WorkspaceActor;

const CONTRACT_TEXT = 'Điều 1. Bên B giao hàng trong vòng 30 ngày kể từ ngày ký hợp đồng. Đợt 1 tạm ứng 30% sau khi ký.';
const ANSWER = JSON.stringify({
  project: { name: 'Cung cấp tủ RMU', customerName: 'Công ty A (Bên A)' },
  contract: { code: 'HD-AI', name: 'Mua bán', value: 500 },
  signing: [{ title: 'Ký hợp đồng', type: 'milestone', quote: '' }],
  execution: [
    {
      title: 'Giao hàng',
      type: 'phase',
      quote: '',
      children: [{ title: 'Giao tủ', type: 'task', quote: 'giao hàng trong vòng 30 ngày kể từ ngày ký hợp đồng' }],
    },
  ],
  payment: [{ title: 'Nhận thanh toán', type: 'milestone', quote: '' }],
  warnings: [],
});

const crmRecord = (extra: Partial<CrmContractRecord> = {}): CrmContractRecord => ({
  id: CRM_ID,
  code: 'HD-CRM-01',
  title: 'Cung cấp tủ RMU cho NMĐMT',
  status: 'ACTIVE',
  customerId: 'crm-customer-1',
  customerName: 'Công ty Cổ phần A',
  validFrom: '2027-01-05',
  validTo: '2027-04-30',
  signedDate: '2027-01-04',
  value: 1_200_000_000,
  facts: {
    code: 'HD-CRM-01',
    title: 'Cung cấp tủ RMU cho NMĐMT',
    customerName: 'Công ty Cổ phần A',
    lines: [{ name: 'Tủ RMU', quantity: 4, unit: 'Bộ' }],
    paymentTerms: [{ seq: 1, name: 'Tạm ứng', conditionLabel: 'Khi ký hợp đồng', percent: 30 }],
  },
  ...extra,
});

function setup(
  options: {
    model?: ProposalModel | null;
    answers?: string[];
    crm?: CrmContractRecord;
    text?: string;
    ownCompanies?: string[];
    /** Cài đặt đã lưu (JSON thô); vắng là chưa lưu. */
    settings?: unknown;
    projectGroups?: string[];
  } = {},
) {
  const answers = [...(options.answers ?? [ANSWER])];
  let slots = 0;
  const model = {
    tryAcquire: jest.fn(() => {
      if (slots >= 1) return false;
      slots += 1;
      return true;
    }),
    release: jest.fn(() => {
      slots -= 1;
    }),
    chat: jest.fn(async () => ({ content: answers.shift() ?? ANSWER, finishReason: 'stop' })),
  };
  const reader = { extract: jest.fn(async () => ({ format: 'docx' as const, markdown: options.text ?? CONTRACT_TEXT })) };
  const crm = {
    contract: jest.fn(async () => options.crm ?? crmRecord()),
    documentContent: jest.fn(async () => ({ body: new Uint8Array([1]), fileName: 'HĐ.docx', entityType: 'contract', entityId: CRM_ID })),
  } as unknown as jest.Mocked<CrmContractSource>;
  let nextId = 0;
  const workItems = {
    create: jest.fn(async (_actor: WorkspaceActor, input: { title: string; parentId?: string; itemType?: string }) => {
      if (input.title.startsWith('LỖI')) throw new WorkspaceError('X', 'lỗi');
      nextId += 1;
      return { id: `wi-${nextId}` };
    }),
  };
  const projects = {
    create: jest.fn(async (_actor: WorkspaceActor, input: { name: string; customerId?: string }) => ({ id: 'project-1', code: 'DA-01', name: input.name, customerId: input.customerId })),
    applyAutoUnits: jest.fn(async () => undefined),
  };
  const contracts = { create: jest.fn(async () => ({ id: 'contract-1' })) };
  const related = { linkToProject: jest.fn(async () => ({ objectId: CRM_ID })) };
  const store = {
    customer: { findById: jest.fn(async (_tenant: string, id: string) => (id === 'customer-1' ? { id } : null)) },
    contract: { findByCode: jest.fn(async (_tenant: string, code: string) => (code === 'TRUNG' ? { id: 'x' } : null)) },
    settings: { get: jest.fn(async () => options.settings ?? null), set: jest.fn(async () => undefined) },
    projectGroup: { list: jest.fn(async () => (options.projectGroups ?? []).map((name, index) => ({ id: `g${index}`, name }))) },
  };
  const crmCustomers = { link: jest.fn(async () => ({ id: 'customer-1' })) };
  const service = new ProjectProposalService({
    store: store as never,
    projects: projects as never,
    workItems: workItems as never,
    contracts: contracts as never,
    related: related as never,
    reader,
    model: options.model === null ? undefined : (options.model ?? model),
    crm,
    crmCustomers: crmCustomers as never,
    ownCompanies: options.ownCompanies,
  });
  return { service, model, reader, crm, workItems, projects, contracts, related, store, crmCustomers };
}

const FILE = { buffer: new Uint8Array([1, 2]), fileName: 'hop-dong.docx' };
const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return `${(error as WorkspaceError).code}:${(error as WorkspaceError).statusCode}`;
  }
};

describe('ProjectProposalService.propose', () => {
  it('BE-32: tệp tải lên ra bản nháp, đối chiếu câu gốc, trả slot', async () => {
    const { service, model, reader } = setup();
    const proposal = await service.propose(actor(), TOKEN, { file: FILE });
    expect(reader.extract).toHaveBeenCalledWith(FILE.buffer, 'hop-dong.docx');
    expect(proposal.source).toEqual({ kind: 'upload', fileName: 'hop-dong.docx', format: 'docx', chars: CONTRACT_TEXT.length });
    expect(proposal.items[1]).toMatchObject({ title: '2. TRIỂN KHAI CÔNG VIỆC', frame: true });
    expect(proposal.items[1].children[0].children[0]).toMatchObject({ title: 'Giao tủ', grounded: true });
    expect(proposal.contract).toEqual({ code: 'HD-AI', name: 'Mua bán', value: 500 });
    const [messages, options] = model.chat.mock.calls[0] as unknown as [{ content: string }[], { maxTokens: number }];
    expect(messages[1].content).toContain(CONTRACT_TEXT);
    expect(options.maxTokens).toBe(6000);
    expect(model.release).toHaveBeenCalledTimes(1);
  });

  it('BE-33: chỉ dữ liệu CRM: mô hình nhận khối dữ liệu, tên khách, ngày, hợp đồng lấy từ CRM', async () => {
    const { service, model, crm, reader } = setup();
    const proposal = await service.propose(actor(), TOKEN, { crmContractId: CRM_ID });
    expect(crm.contract).toHaveBeenCalledWith({ tenantId: TENANT, userId: 'user-1', accessToken: TOKEN }, CRM_ID);
    expect(reader.extract).not.toHaveBeenCalled();
    const [messages] = model.chat.mock.calls[0] as unknown as [{ content: string }[]];
    expect(messages[1].content).toContain('Số hợp đồng: HD-CRM-01');
    expect(messages[1].content).not.toContain('1200000000');
    expect(proposal.project).toMatchObject({
      customerName: 'Công ty Cổ phần A',
      crmCustomerId: 'crm-customer-1',
      startDate: '2027-01-05',
      endDate: '2027-04-30',
    });
    expect(proposal.contract).toEqual({ code: 'HD-CRM-01', name: 'Cung cấp tủ RMU cho NMĐMT', value: 1_200_000_000, signedDate: '2027-01-04' });
    expect(proposal.source).toMatchObject({ kind: 'crm', crmContractId: CRM_ID, crmContractCode: 'HD-CRM-01' });
  });

  it('BE-34: CRM kèm tệp: mô hình nhận cả văn bản và dữ liệu CRM', async () => {
    const { service, model, crm } = setup();
    const proposal = await service.propose(actor(), TOKEN, { crmContractId: CRM_ID, crmDocumentId: DOC_ID });
    expect(crm.documentContent).toHaveBeenCalledWith(expect.anything(), DOC_ID, 20 * 1024 * 1024);
    const [messages] = model.chat.mock.calls[0] as unknown as [{ content: string }[]];
    expect(messages[1].content).toContain(CONTRACT_TEXT);
    expect(messages[1].content).toContain('Số hợp đồng: HD-CRM-01');
    expect(proposal.source).toMatchObject({ fileName: 'HĐ.docx', crmDocumentId: DOC_ID });
  });

  it('BE-29, BE-30: hợp đồng chưa Hiệu lực; tệp không thuộc hợp đồng; không gọi mô hình', async () => {
    const draft = setup({ crm: crmRecord({ status: 'DRAFT' }) });
    expect(await codeOf(draft.service.propose(actor(), TOKEN, { crmContractId: CRM_ID }))).toBe('CRM_CONTRACT_NOT_ACTIVE:409');
    expect(draft.model.chat).not.toHaveBeenCalled();
    expect(draft.model.release).toHaveBeenCalledTimes(1);
    const other = setup();
    other.crm.documentContent.mockResolvedValueOnce({ body: new Uint8Array([1]), fileName: 'x.docx', entityType: 'contract', entityId: 'khac' });
    expect(await codeOf(other.service.propose(actor(), TOKEN, { crmContractId: CRM_ID, crmDocumentId: DOC_ID }))).toBe(
      'CONTRACT_DOCUMENT_MISMATCH:422',
    );
    expect(other.model.chat).not.toHaveBeenCalled();
  });

  it('BE-35: không có nguồn; tệp CRM thiếu hợp đồng; vừa tệp vừa tệp CRM', async () => {
    const { service } = setup();
    expect(await codeOf(service.propose(actor(), TOKEN, {}))).toBe('CONTRACT_EMPTY:422');
    expect(await codeOf(service.propose(actor(), TOKEN, { crmDocumentId: DOC_ID, file: FILE }))).toBe('VALIDATION:400');
    expect(await codeOf(service.propose(actor(), TOKEN, { crmContractId: CRM_ID, crmDocumentId: DOC_ID, file: FILE }))).toBe('VALIDATION:400');
  });

  it('BE-36: không có quyền tạo dự án: không đọc tệp, không gọi CRM hay mô hình', async () => {
    const { service, reader, crm, model } = setup();
    expect(await codeOf(service.propose(actor({ canCreateProjects: false }), TOKEN, { file: FILE }))).toBe('WORKSPACE_ACTION_FORBIDDEN:403');
    expect(await codeOf(service.propose(actor({ canWriteTasks: false }), TOKEN, { crmContractId: CRM_ID }))).toBe('WORKSPACE_ACTION_FORBIDDEN:403');
    expect(reader.extract).not.toHaveBeenCalled();
    expect(crm.contract).not.toHaveBeenCalled();
    expect(model.tryAcquire).not.toHaveBeenCalled();
  });

  it('BE-37: tắt thì AI_DISABLED; hết lượt thì AI_BUSY', async () => {
    expect(await codeOf(setup({ model: null }).service.propose(actor(), TOKEN, { file: FILE }))).toBe('AI_DISABLED:503');
    const busy = setup();
    busy.model.tryAcquire.mockReturnValueOnce(false);
    expect(await codeOf(busy.service.propose(actor(), TOKEN, { file: FILE }))).toBe('AI_BUSY:429');
    expect(busy.model.release).not.toHaveBeenCalled();
  });

  it('BE-38: văn bản quá dài thì báo, không gọi mô hình; bản scan báo đúng mã', async () => {
    const long = setup({ text: 'Điều khoản '.repeat(10_000) });
    expect(await codeOf(long.service.propose(actor(), TOKEN, { file: FILE }))).toBe('CONTRACT_TOO_LONG:413');
    expect(long.model.chat).not.toHaveBeenCalled();
    const scan = setup();
    scan.reader.extract.mockRejectedValueOnce(Object.assign(new Error('scan'), { code: 'CONTRACT_SCANNED_UNSUPPORTED' }));
    expect(await codeOf(scan.service.propose(actor(), TOKEN, { file: FILE }))).toBe('CONTRACT_SCANNED_UNSUPPORTED:422');
    expect(scan.model.release).toHaveBeenCalledTimes(1);
  });

  it('BE-39: JSON hỏng rồi đúng thì thành công sau 2 lần; hỏng 2 lần thì AI_INVALID_OUTPUT; lỗi mô hình đổi mã', async () => {
    const retry = setup({ answers: ['không phải json', ANSWER] });
    await expect(retry.service.propose(actor(), TOKEN, { file: FILE })).resolves.toBeDefined();
    expect(retry.model.chat).toHaveBeenCalledTimes(2);
    const broken = setup({ answers: ['{"items": []}', '{"x":1}'] });
    expect(await codeOf(broken.service.propose(actor(), TOKEN, { file: FILE }))).toBe('AI_INVALID_OUTPUT:502');
    expect(broken.model.release).toHaveBeenCalledTimes(1);
    const down = setup();
    down.model.chat.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'AI_UNAVAILABLE' }));
    expect(await codeOf(down.service.propose(actor(), TOKEN, { file: FILE }))).toBe('AI_UNAVAILABLE:503');
  });

  it('tên doanh nghiệp mình đưa vào prompt; mô hình lấy nhầm chính mình làm khách thì bỏ gợi ý', async () => {
    const answer = JSON.stringify({ ...JSON.parse(ANSWER), project: { name: 'X', customerName: 'CÔNG TY CỔ PHẦN NĂNG LƯỢNG SAVINA' } });
    const own = setup({ answers: [answer], ownCompanies: ['Công ty Cổ phần Năng lượng Savina'] });
    const proposal = await own.service.propose(actor(), TOKEN, { file: FILE });
    const [messages] = own.model.chat.mock.calls[0] as unknown as [{ content: string }[]];
    expect(messages[0].content).toContain('không phải Công ty Cổ phần Năng lượng Savina');
    expect(proposal.project.customerName).toBeUndefined();
    const generic = setup();
    await generic.service.propose(actor(), TOKEN, { file: FILE });
    const [genericMessages] = generic.model.chat.mock.calls[0] as unknown as [{ content: string }[]];
    expect(genericMessages[0].content).toContain('không phải doanh nghiệp đang lập dự án');
  });

  it('không được xem tiền thì bản nháp không có giá trị hợp đồng, tên dự án không ghép giá trị', async () => {
    const { service } = setup();
    const proposal = await service.propose(actor({ canReadFinance: false }), TOKEN, { crmContractId: CRM_ID });
    expect(proposal.contract.value).toBeUndefined();
    expect(proposal.project.name).toBe('Cung cấp tủ RMU - Công ty Cổ phần A');
  });
});

describe('ProjectProposalService.propose theo Cài đặt (E8.T5)', () => {
  it('chưa lưu cài đặt: khung 4 nhóm mặc định, tên theo mẫu mặc định, có mốc', async () => {
    const { service, store } = setup();
    const proposal = await service.propose(actor(), TOKEN, { file: FILE });
    expect(store.settings.get).toHaveBeenCalledWith(TENANT, 'project_proposal_settings');
    expect(proposal.items.map((item) => [item.title, item.children.length])).toEqual([
      ['1. KÝ KẾT HỢP ĐỒNG', 1],
      ['2. TRIỂN KHAI CÔNG VIỆC', 1],
      ['3. CHI PHÍ LIÊN QUAN CỦA DỰ ÁN', 0],
      ['4. HỒ SƠ THANH TOÁN', 1],
    ]);
    expect(proposal.items[0].children[0]).toMatchObject({ title: 'Ký hợp đồng', itemType: 'milestone' });
    expect(proposal.project.name).toBe('Cung cấp tủ RMU - Công ty A (Bên A) - 500 VND');
  });

  it('cài đặt đã lưu: khung, đánh số, mốc, số mục, mẫu tên, tên doanh nghiệp, hướng dẫn thêm', async () => {
    const settings = {
      groups: [{ name: 'Thực hiện', role: 'execution' }],
      numberGroups: false,
      useMilestones: false,
      maxItems: 30,
      nameTemplate: '{so_hd} {ten}',
      suggestProjectGroup: false,
      ownCompanies: ['Công ty Mình'],
      extraInstructions: 'Ghi rõ tên trạm.',
    };
    const { service, model, store } = setup({ settings, ownCompanies: ['Tên từ biến môi trường'] });
    const proposal = await service.propose(actor(), TOKEN, { file: FILE });
    expect(proposal.items.map((item) => [item.title, item.itemType])).toEqual([
      ['Ký hợp đồng', 'task'],
      ['Thực hiện', 'phase'],
      ['Nhận thanh toán', 'task'],
    ]);
    expect(proposal.project.name).toBe('HD-AI Cung cấp tủ RMU');
    expect(store.projectGroup.list).not.toHaveBeenCalled();
    const [messages] = model.chat.mock.calls[0] as unknown as [{ content: string }[]];
    expect(messages[0].content).toContain('không phải Công ty Mình');
    expect(messages[0].content).not.toContain('Tên từ biến môi trường');
    expect(messages[0].content).toContain('nên không quá 30 mục');
    expect(messages[0].content).toContain('Ghi rõ tên trạm.');
  });

  it('nhóm dự án: mô hình chọn trong danh mục (enum), chỉ nhận nhóm có trong danh mục', async () => {
    const pick = (group: string) => JSON.stringify({ ...JSON.parse(ANSWER), project: { name: 'X', projectGroup: group } });
    const ok = setup({ answers: [pick('dịch vụ thí nghiệm')], projectGroups: ['Bán hàng ngoài EVN', 'Dịch vụ Thí nghiệm'] });
    const proposal = await ok.service.propose(actor(), TOKEN, { file: FILE });
    expect(proposal.project.projectType).toBe('Dịch vụ Thí nghiệm');
    const [, options] = ok.model.chat.mock.calls[0] as unknown as [unknown, { jsonSchema: { schema: { properties: { project: { properties: Record<string, { enum?: string[] }> } } } } }];
    expect(options.jsonSchema.schema.properties.project.properties['projectGroup']?.enum).toEqual(['Bán hàng ngoài EVN', 'Dịch vụ Thí nghiệm']);
    const unknown = setup({ answers: [pick('Nhóm bịa')], projectGroups: ['Bán hàng ngoài EVN'] });
    expect((await unknown.service.propose(actor(), TOKEN, { file: FILE })).project.projectType).toBeUndefined();
  });
});

describe('ProjectProposalService: Cài đặt (E8.T5)', () => {
  const valid = {
    groups: [{ name: ' Ký kết ', role: 'signing' }],
    numberGroups: true,
    useMilestones: true,
    maxItems: 20,
    nameTemplate: '{ten}',
    suggestProjectGroup: true,
    ownCompanies: [' Công ty Mình ', ''],
    extraInstructions: '',
  };

  it('đọc: chưa lưu thì mặc định kèm tên doanh nghiệp từ biến môi trường; canEdit theo quyền quản lý', async () => {
    const { service } = setup({ ownCompanies: ['Công ty Env'] });
    const result = await service.getSettings(actor({ canManage: false, isTenantAdmin: false }));
    expect(result.saved).toBe(false);
    expect(result.canEdit).toBe(false);
    expect(result.settings.groups).toHaveLength(4);
    expect(result.settings.ownCompanies).toEqual(['Công ty Env']);
    expect((await service.getSettings(actor({ canManage: true }))).canEdit).toBe(true);
  });

  it('lưu: chỉ quản lý; làm sạch rồi lưu cả cài đặt; sai thì báo lỗi, không lưu', async () => {
    const { service, store } = setup();
    expect(await codeOf(service.saveSettings(actor({ canManage: false, isTenantAdmin: false }), valid))).toBe('PROJECT_FORBIDDEN:403');
    const saved = await service.saveSettings(actor({ canManage: true }), valid);
    expect(saved.settings.groups).toEqual([{ name: 'Ký kết', role: 'signing' }]);
    expect(saved.settings.ownCompanies).toEqual(['Công ty Mình']);
    expect(store.settings.set).toHaveBeenCalledWith(TENANT, 'project_proposal_settings', saved.settings, 'user-1');
    store.settings.set.mockClear();
    const twoSigning = { ...valid, groups: [{ name: 'A', role: 'signing' }, { name: 'B', role: 'signing' }] };
    expect(await codeOf(service.saveSettings(actor({ isTenantAdmin: true }), twoSigning))).toBe('VALIDATION:400');
    expect(await codeOf(service.saveSettings(actor({ canManage: true }), { ...valid, maxItems: '20' }))).toBe('VALIDATION:400');
    expect(store.settings.set).not.toHaveBeenCalled();
  });
});

describe('ProjectProposalService.createFromProposal', () => {
  const items = [
    {
      title: 'Giai đoạn 1',
      itemType: 'phase',
      children: [
        { title: 'Việc 1', itemType: 'task', plannedEnd: '2027-02-01' },
        { title: 'Việc 2', itemType: 'task', children: [{ title: 'Việc 2.1', itemType: 'task' }] },
      ],
    },
    { title: 'Nghiệm thu', itemType: 'milestone', description: 'Sau khi giao đủ' },
  ];
  const request = (extra: Record<string, unknown> = {}) =>
    ({ project: { name: 'Dự án RMU', customerId: 'customer-1' }, items, contract: { mode: 'none' }, ...extra }) as never;

  it('BE-40: tạo dự án không kèm việc mặc định, cây theo thứ tự cha trước con', async () => {
    const { service, projects, workItems } = setup();
    const result = await service.createFromProposal(actor(), TOKEN, request({ project: { name: 'Dự án RMU', initialTasks: ['x'] } }));
    expect(projects.create.mock.calls[0][1]).toEqual({ name: 'Dự án RMU' });
    expect(workItems.create.mock.calls.map((call) => [call[1].title, call[1].parentId, call[1].itemType])).toEqual([
      ['Giai đoạn 1', undefined, 'phase'],
      ['Việc 1', 'wi-1', 'task'],
      ['Việc 2', 'wi-1', 'task'],
      ['Việc 2.1', 'wi-3', 'task'],
      ['Nghiệm thu', undefined, 'milestone'],
    ]);
    expect(workItems.create.mock.calls[1][1]).toMatchObject({ projectId: 'project-1', plannedEnd: '2027-02-01' });
    expect(result).toMatchObject({ id: 'project-1', tasks: { created: 5, failed: 0 }, contract: { status: 'skipped' } });
  });

  it('BE-41: việc lỗi thì các con của nó cũng lỗi, việc khác vẫn tạo', async () => {
    const { service } = setup();
    const result = await service.createFromProposal(
      actor(),
      TOKEN,
      request({ items: [{ title: 'LỖI cha', itemType: 'phase', children: [{ title: 'A', itemType: 'task' }, { title: 'B', itemType: 'task' }] }, { title: 'C', itemType: 'task' }] }),
    );
    expect(result.tasks).toEqual({ created: 1, failed: 3 });
  });

  it('BE-42: cây sai thì không tạo dự án', async () => {
    const { service, projects } = setup();
    const deep = [{ title: 'A', itemType: 'task', children: [{ title: 'B', itemType: 'task', children: [{ title: 'C', itemType: 'task', children: [{ title: 'D', itemType: 'task' }] }] }] }];
    expect(await codeOf(service.createFromProposal(actor(), TOKEN, request({ items: deep })))).toBe('VALIDATION:400');
    expect(await codeOf(service.createFromProposal(actor(), TOKEN, request({ items: [] })))).toBe('VALIDATION:400');
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('BE-43: không quyền tạo dự án; lỗi hạn mức từ tạo dự án trả nguyên, không tạo việc', async () => {
    const { service, projects, workItems } = setup();
    expect(await codeOf(service.createFromProposal(actor({ canCreateProjects: false }), TOKEN, request()))).toBe('WORKSPACE_ACTION_FORBIDDEN:403');
    projects.create.mockRejectedValueOnce(new WorkspaceError('TENANT_PROJECT_LIMIT', 'Đã đạt hạn mức dự án.', 409));
    expect(await codeOf(service.createFromProposal(actor(), TOKEN, request()))).toBe('TENANT_PROJECT_LIMIT:409');
    expect(workItems.create).not.toHaveBeenCalled();
  });

  it('BE-44: gắn hợp đồng Kinh doanh qua đối tượng liên quan', async () => {
    const { service, related, crm } = setup();
    const result = await service.createFromProposal(actor(), TOKEN, request({ contract: { mode: 'crm', crmContractId: CRM_ID } }));
    expect(crm.contract).toHaveBeenCalledTimes(1);
    expect(related.linkToProject).toHaveBeenCalledWith(expect.anything(), TOKEN, 'project-1', { kind: 'crm.contract', objectId: CRM_ID });
    expect(result.contract).toEqual({ status: 'linked', contractId: CRM_ID });
  });

  it('BE-45: hợp đồng Kinh doanh hết Hiệu lực lúc xác nhận thì không tạo dự án', async () => {
    const { service, projects } = setup({ crm: crmRecord({ status: 'CANCELLED' }) });
    expect(await codeOf(service.createFromProposal(actor(), TOKEN, request({ contract: { mode: 'crm', crmContractId: CRM_ID } })))).toBe(
      'CRM_CONTRACT_NOT_ACTIVE:409',
    );
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('BE-46: lưu hợp đồng Workspace gắn dự án mới', async () => {
    const { service, contracts } = setup();
    const result = await service.createFromProposal(
      actor(),
      TOKEN,
      request({ contract: { mode: 'create', code: ' HD-01 ', name: 'Mua bán tủ', value: 1000, signedDate: '2027-01-04' } }),
    );
    expect(contracts.create).toHaveBeenCalledWith(expect.anything(), {
      customerId: 'customer-1',
      code: 'HD-01',
      name: 'Mua bán tủ',
      status: 'active',
      value: 1000,
      signedDate: '2027-01-04',
      projectId: 'project-1',
    });
    expect(result.contract).toEqual({ status: 'created', contractId: 'contract-1' });
  });

  it('BE-47: mã hợp đồng trùng, thiếu khách, ngày sai thì báo trước khi tạo dự án', async () => {
    const { service, projects } = setup();
    expect(await codeOf(service.createFromProposal(actor(), TOKEN, request({ contract: { mode: 'create', code: 'TRUNG', name: 'A' } })))).toBe(
      'CONTRACT_CODE_CONFLICT:409',
    );
    expect(
      await codeOf(service.createFromProposal(actor(), TOKEN, request({ project: { name: 'X' }, contract: { mode: 'create', code: 'HD-02', name: 'A' } }))),
    ).toBe('VALIDATION:400');
    expect(await codeOf(service.createFromProposal(actor(), TOKEN, request({ contract: { mode: 'create', code: 'HD-03', name: 'A', signedDate: '2027-02-30' } })))).toBe(
      'VALIDATION:400',
    );
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('BE-48: không có quyền tạo hợp đồng thì vẫn tạo dự án, hợp đồng bỏ qua kèm câu báo', async () => {
    const { service, projects, contracts } = setup();
    const result = await service.createFromProposal(
      actor({ canWriteCustomers: false }),
      TOKEN,
      request({ contract: { mode: 'create', code: 'HD-04', name: 'A', value: 10 } }),
    );
    expect(projects.create).toHaveBeenCalled();
    expect(contracts.create).not.toHaveBeenCalled();
    expect(result.contract).toMatchObject({ status: 'skipped', message: expect.stringContaining('không có quyền') });
  });

  it('BE-49: gắn hợp đồng lỗi sau khi tạo: dự án và việc còn, trạng thái failed kèm câu báo', async () => {
    const { service, related } = setup();
    related.linkToProject.mockRejectedValueOnce(new WorkspaceError('RELATED_FORBIDDEN', 'Bạn không xem được hợp đồng này.', 403));
    const result = await service.createFromProposal(actor(), TOKEN, request({ contract: { mode: 'crm', crmContractId: CRM_ID } }));
    expect(result.tasks.created).toBe(5);
    expect(result.contract).toEqual({ status: 'failed', message: 'Bạn không xem được hợp đồng này.' });
  });

  it('BE-50: khách Kinh doanh: tạo hoặc gắn bản sao cục bộ rồi gắn vào dự án', async () => {
    const { service, crmCustomers, projects } = setup();
    await service.createFromProposal(actor(), TOKEN, request({ project: { name: 'Dự án', crmCustomerId: 'crm-customer-1' } }));
    expect(crmCustomers.link).toHaveBeenCalledWith(expect.anything(), 'crm-customer-1');
    expect(projects.create.mock.calls[0][1]).toEqual({ name: 'Dự án', customerId: 'customer-1' });
  });
});
