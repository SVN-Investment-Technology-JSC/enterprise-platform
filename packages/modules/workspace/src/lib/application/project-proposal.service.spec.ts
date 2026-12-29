import type { ProjectProposalRequest } from '@enterprise-platform/contracts-workspace';
import { WorkspaceError } from '../domain/workspace.error.js';
import type { CrmContractRecord, CrmContractSource } from './project-proposal.port.js';
import { ProjectProposalService } from './project-proposal.service.js';
import type { WorkspaceActor } from './workspace.application.js';

const TENANT = 'tenant-1';
const CRM_ID = '11111111-1111-4111-8111-111111111111';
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

type Reading = ProjectProposalRequest['reading'];
/** Kết quả Trợ lý đọc hợp đồng, do trình duyệt gửi lại. */
const reading = (fields: Record<string, string> = {}, rest: Partial<Reading> = {}): Reading => ({
  status: 'ready',
  key: 'workspace.project.outline',
  ref: 'a'.repeat(64),
  generatedAt: '2026-12-29T03:00:00.000Z',
  source: 'text',
  chars: 1200,
  pages: 0,
  readPages: 0,
  fields: { projectName: 'Cung cấp tủ RMU', customerName: 'Công ty A (Bên A)', contractCode: 'HD-AI', contractName: 'Mua bán', contractValue: '500', ...fields },
  sections: {
    signing: [{ kind: 'milestone', fields: { title: 'Ký hợp đồng' } }],
    execution: [
      {
        kind: 'phase',
        fields: { title: 'Giao hàng' },
        children: [{ kind: 'task', fields: { title: 'Giao tủ' }, quote: 'giao hàng trong vòng 30 ngày kể từ ngày ký hợp đồng', found: true }],
      },
    ],
    payment: [{ kind: 'milestone', fields: { title: 'Nhận thanh toán' } }],
  },
  warnings: [],
  ...rest,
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
    crm?: CrmContractRecord;
    /** Cài đặt đã lưu (JSON thô); vắng là chưa lưu. */
    settings?: unknown;
    projectGroups?: string[];
  } = {},
) {
  const crm = {
    contract: jest.fn(async () => options.crm ?? crmRecord()),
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
    crm,
    crmCustomers: crmCustomers as never,
  });
  return { service, crm, workItems, projects, contracts, related, store, crmCustomers };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return `${(error as WorkspaceError).code}:${(error as WorkspaceError).statusCode}`;
  }
};

describe('ProjectProposalService.outlineInput', () => {
  it('chưa có cài đặt: chỉ gửi số mục gợi ý và danh mục nhóm dự án', async () => {
    const { service, crm } = setup({ projectGroups: ['Bán hàng ngoài EVN', 'Dịch vụ Thí nghiệm'] });
    expect(await service.outlineInput(actor(), TOKEN)).toEqual({
      params: { projectGroups: ['Bán hàng ngoài EVN', 'Dịch vụ Thí nghiệm'] },
      maxItems: 25,
    });
    expect(crm.contract).not.toHaveBeenCalled();
  });

  it('cài đặt đã lưu: tên doanh nghiệp, hướng dẫn thêm, số mục; tắt gợi ý nhóm thì không đọc danh mục', async () => {
    const { service, store } = setup({
      settings: { ownCompanies: ['Công ty Mình'], extraInstructions: 'Ghi rõ tên trạm.', maxItems: 30, suggestProjectGroup: false },
      projectGroups: ['A'],
    });
    expect(await service.outlineInput(actor(), TOKEN)).toEqual({
      params: { ownCompanies: ['Công ty Mình'], instructions: 'Ghi rõ tên trạm.' },
      maxItems: 30,
    });
    expect(store.projectGroup.list).not.toHaveBeenCalled();
  });

  it('BE-33: hợp đồng Kinh doanh: kèm dữ liệu hợp đồng, không có giá trị', async () => {
    const { service, crm } = setup();
    const input = await service.outlineInput(actor(), TOKEN, ` ${CRM_ID} `);
    expect(crm.contract).toHaveBeenCalledWith({ tenantId: TENANT, userId: 'user-1', accessToken: TOKEN }, CRM_ID);
    expect(input.text).toContain('Số hợp đồng: HD-CRM-01');
    expect(input.text).not.toMatch(/1[.,]?200[.,]?000[.,]?000/);
  });

  it('BE-29, BE-36: hợp đồng chưa Hiệu lực; không có quyền tạo dự án thì không đọc Kinh doanh', async () => {
    const draft = setup({ crm: crmRecord({ status: 'DRAFT' }) });
    expect(await codeOf(draft.service.outlineInput(actor(), TOKEN, CRM_ID))).toBe('CRM_CONTRACT_NOT_ACTIVE:409');
    const denied = setup();
    expect(await codeOf(denied.service.outlineInput(actor({ canCreateProjects: false }), TOKEN, CRM_ID))).toBe('WORKSPACE_ACTION_FORBIDDEN:403');
    expect(denied.crm.contract).not.toHaveBeenCalled();
  });
});

describe('ProjectProposalService.propose', () => {
  it('BE-32: kết quả Trợ lý đọc thành bản nháp theo khung mặc định, không ghi gì', async () => {
    const { service, projects, store } = setup();
    const proposal = await service.propose(actor(), TOKEN, { reading: reading() });
    expect(store.settings.get).toHaveBeenCalledWith(TENANT, 'project_proposal_settings');
    expect(proposal.source).toEqual({ kind: 'upload' });
    expect(proposal.items.map((item) => [item.title, item.children.length])).toEqual([
      ['1. KÝ KẾT HỢP ĐỒNG', 1],
      ['2. TRIỂN KHAI CÔNG VIỆC', 1],
      ['3. CHI PHÍ LIÊN QUAN CỦA DỰ ÁN', 0],
      ['4. HỒ SƠ THANH TOÁN', 1],
    ]);
    expect(proposal.items[0].children[0]).toMatchObject({ title: 'Ký hợp đồng', itemType: 'milestone' });
    expect(proposal.items[1].children[0].children[0]).toMatchObject({ title: 'Giao tủ', grounded: true });
    expect(proposal.contract).toEqual({ code: 'HD-AI', name: 'Mua bán', value: 500 });
    expect(proposal.project.name).toBe('Cung cấp tủ RMU - Công ty A (Bên A) - 500 VND');
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('BE-33: hợp đồng Kinh doanh: tên khách, ngày, mã, giá trị lấy từ Kinh doanh; bỏ cảnh báo giá trị bị ẩn', async () => {
    const { service, crm } = setup();
    const proposal = await service.propose(actor(), TOKEN, {
      reading: reading({}, { warnings: ['Giá trị hợp đồng được ẩn.', 'Phạt chậm 0,1%/ngày.'] }),
      crmContractId: CRM_ID,
    });
    expect(crm.contract).toHaveBeenCalledWith({ tenantId: TENANT, userId: 'user-1', accessToken: TOKEN }, CRM_ID);
    expect(proposal.project).toMatchObject({
      customerName: 'Công ty Cổ phần A',
      crmCustomerId: 'crm-customer-1',
      startDate: '2027-01-05',
      endDate: '2027-04-30',
    });
    expect(proposal.contract).toEqual({ code: 'HD-CRM-01', name: 'Cung cấp tủ RMU cho NMĐMT', value: 1_200_000_000, signedDate: '2027-01-04' });
    expect(proposal.source).toEqual({ kind: 'crm', crmContractId: CRM_ID, crmContractCode: 'HD-CRM-01' });
    expect(proposal.warnings).toEqual(['Phạt chậm 0,1%/ngày.']);
  });

  it('BE-29, BE-35, BE-36: hợp đồng hết Hiệu lực; kết quả không dùng được; không có quyền tạo dự án', async () => {
    const draft = setup({ crm: crmRecord({ status: 'DRAFT' }) });
    expect(await codeOf(draft.service.propose(actor(), TOKEN, { reading: reading(), crmContractId: CRM_ID }))).toBe('CRM_CONTRACT_NOT_ACTIVE:409');
    const { service, crm } = setup();
    for (const body of [undefined, {}, { reading: 'x' }, { reading: reading({}, { sections: {} }) }]) {
      expect(await codeOf(service.propose(actor(), TOKEN, body as never))).toBe('CONTRACT_EMPTY:422');
    }
    const input = { reading: reading(), crmContractId: CRM_ID };
    expect(await codeOf(service.propose(actor({ canCreateProjects: false }), TOKEN, input))).toBe('WORKSPACE_ACTION_FORBIDDEN:403');
    expect(await codeOf(service.propose(actor({ canWriteTasks: false }), TOKEN, input))).toBe('WORKSPACE_ACTION_FORBIDDEN:403');
    expect(crm.contract).not.toHaveBeenCalled();
  });

  it('lấy nhầm chính mình làm khách thì bỏ gợi ý khách', async () => {
    const { service } = setup({ settings: { ownCompanies: ['Công ty Cổ phần Năng lượng Savina'] } });
    const proposal = await service.propose(actor(), TOKEN, { reading: reading({ customerName: 'CÔNG TY CỔ PHẦN NĂNG LƯỢNG SAVINA' }) });
    expect(proposal.project.customerName).toBeUndefined();
  });

  it('không được xem tiền thì bản nháp không có giá trị hợp đồng, tên dự án không ghép giá trị', async () => {
    const { service } = setup();
    const proposal = await service.propose(actor({ canReadFinance: false }), TOKEN, { reading: reading(), crmContractId: CRM_ID });
    expect(proposal.contract.value).toBeUndefined();
    expect(proposal.project.name).toBe('Cung cấp tủ RMU - Công ty Cổ phần A');
  });

  it('theo cài đặt đã lưu: khung, đánh số, mốc, mẫu tên (E8.T5)', async () => {
    const { service } = setup({
      settings: { groups: [{ name: 'Thực hiện', role: 'execution' }], numberGroups: false, useMilestones: false, nameTemplate: '{so_hd} {ten}' },
    });
    const proposal = await service.propose(actor(), TOKEN, { reading: reading() });
    expect(proposal.items.map((item) => [item.title, item.itemType])).toEqual([
      ['Ký hợp đồng', 'task'],
      ['Thực hiện', 'phase'],
      ['Nhận thanh toán', 'task'],
    ]);
    expect(proposal.project.name).toBe('HD-AI Cung cấp tủ RMU');
  });

  it('nhóm dự án: chỉ nhận nhóm có trong danh mục, trả đúng tên trong danh mục', async () => {
    const { service } = setup({ projectGroups: ['Bán hàng ngoài EVN', 'Dịch vụ Thí nghiệm'] });
    const groupOf = async (projectGroup: string) => (await service.propose(actor(), TOKEN, { reading: reading({ projectGroup }) })).project.projectType;
    expect(await groupOf('dịch vụ thí nghiệm')).toBe('Dịch vụ Thí nghiệm');
    expect(await groupOf('Nhóm bịa')).toBeUndefined();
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

  it('đọc: chưa lưu thì mặc định; canEdit theo quyền quản lý', async () => {
    const { service } = setup();
    const result = await service.getSettings(actor({ canManage: false, isTenantAdmin: false }));
    expect(result.saved).toBe(false);
    expect(result.canEdit).toBe(false);
    expect(result.settings.groups).toHaveLength(4);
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
