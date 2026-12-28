import { reportSections, type ReportDocument } from '@enterprise-platform/contracts-workspace';
import { ReportForbiddenError, WorkspaceValidationError } from '../../domain/workspace.error.js';
import type { WorkspaceActor } from '../workspace.application.js';
import type { WorkspaceStore } from '../workspace-store.port.js';
import { buildFixture, ALL_PEOPLE, COMPANY, ORG_UNITS, TODAY } from './report-center.fixtures.js';
import type { ExtrasResult, ProjectExtrasReader, ProjectVoucherSummary, ReportCenterStore } from './report-center.port.js';
import { audienceAllowed, REPORT_CENTER_SETTINGS_KEY, ReportCenterService } from './report-center.service.js';
import { safeFileName } from './report-file.js';

const actor = (over: Partial<WorkspaceActor> = {}): WorkspaceActor =>
  ({ tenantId: 't1', userId: 'u-minh', displayName: 'Lê Quang Minh', isTenantAdmin: false, canManage: false, canWriteTasks: true, ...over }) as WorkspaceActor;

interface Options {
  readonly level?: 'self' | 'managed' | 'tenant';
  readonly scopeProjectIds?: readonly string[];
  readonly saved?: unknown;
  readonly managedIds?: readonly string[];
  readonly vouchers?: ExtrasResult<ProjectVoucherSummary>;
}

function setup(options: Options = {}) {
  const fixture = buildFixture();
  const level = options.level ?? 'tenant';
  const scopeIds = options.scopeProjectIds ?? fixture.projects.map((project) => project.id);
  const settings = { value: options.saved as unknown, set: jest.fn(async (_t: string, _k: string, value: unknown) => { settings.value = value; }) };
  const finanInputs = jest.fn(async (_t: string, ids: readonly string[]) => new Map([...fixture.finance].filter(([id]) => ids.includes(id))));
  const store = {
    settings: { get: jest.fn(async () => settings.value), set: settings.set },
    finance: { inputs: finanInputs },
    report: { scopedProjectIds: jest.fn(async () => options.managedIds ?? []) },
  } as unknown as WorkspaceStore;
  const data: ReportCenterStore = {
    projects: jest.fn(async (_t, ids) => fixture.projects.filter((project) => ids.includes(project.id))),
    workItems: jest.fn(async (_t, ids, mine) => ({ rows: fixture.items.filter((item) => ids.includes(item.projectId) && (!mine || item.assigneeUserId === mine)), truncated: false })),
    members: jest.fn(async (_t, ids) => fixture.members.filter((member) => ids.includes(member.projectId))),
    progressReports: jest.fn(async () => ({ rows: [], truncated: false })),
    contracts: jest.fn(async (_t, ids) => fixture.contracts.filter((contract) => ids.includes(contract.projectId))),
    documentStats: jest.fn(async () => fixture.documents),
    procedureRefs: jest.fn(async () => ({ rows: fixture.procedureRefs, truncated: false })),
    relatedObjects: jest.fn(async () => ({ rows: fixture.relatedObjects, truncated: false })),
    activity: jest.fn(async () => fixture.activity),
    standaloneTasks: jest.fn(async () => fixture.standalone),
  };
  const customScope = jest.fn(async (_actor: WorkspaceActor, query: { projectIds?: string; groups?: string }) => ({
    timezone: 'Asia/Ho_Chi_Minh', today: TODAY, fromDay: '2026-11-30', toDay: '2026-12-06',
    projectIds: query.projectIds ? scopeIds.filter((id) => query.projectIds?.split(',').includes(id)) : [...scopeIds], level,
  }));
  const reports = { customScope, levelOf: jest.fn(async () => level) };
  const directory = {
    list: jest.fn(async () => ({
      people: [...ALL_PEOPLE].map(([userId, person]) => ({ userId, displayName: person.name, unitNames: person.unitNames, orgNodeIds: person.orgNodeIds })),
      orgNodes: [{ id: 'unit-root', name: COMPANY, kind: 'unit' as const }, ...[...ORG_UNITS].filter(([id]) => id !== 'unit-root').map(([id, name]) => ({ id, name, parentId: 'unit-root', kind: 'unit' as const }))],
      degraded: false,
    })),
  };
  const labels = {
    settings: jest.fn(async () => ({
      workItemStatuses: [{ key: 'todo', label: 'Chưa làm', color: '#000' }, { key: 'done', label: 'Hoàn thành', color: '#000' }],
      projectStatuses: [{ key: 'active', label: 'Đang chạy', color: '#000' }],
      priorities: [{ key: 'normal', label: 'Bình thường', color: '#000' }],
    })),
  };
  const extras: ProjectExtrasReader = {
    vouchers: jest.fn(async (_viewer, ids) => options.vouchers ?? { byProject: new Map([...fixture.vouchers].filter(([id]) => ids.includes(id))) }),
    materialIssues: jest.fn(async (_viewer, ids) => ({ byProject: new Map([...fixture.issues].filter(([id]) => ids.includes(id))) })),
  };
  const renderers = {
    xlsx: jest.fn(async (doc: ReportDocument) => Buffer.from(`xlsx:${doc.key}`)),
    pdf: jest.fn(async (doc: ReportDocument) => Buffer.from(`pdf:${doc.key}`)),
    docx: jest.fn(async (doc: ReportDocument) => Buffer.from(`docx:${doc.key}`)),
    csv: jest.fn((doc: ReportDocument) => Buffer.from(`csv:${doc.key}`)),
  };
  const service = new ReportCenterService(store, data, reports, directory as never, labels as never, renderers, extras, () => new Date('2026-12-06T08:30:00.000Z'));
  return { service, store, data, customScope, extras, renderers, settings, finanInputs, directory };
}

describe('quyền xem theo nhóm đối tượng', () => {
  it('nhân viên (mức self) chỉ thấy nhóm Nhân viên', async () => {
    const { service } = setup({ level: 'self' });
    const catalog = await service.catalog(actor());
    expect(catalog.items.map((item) => item.key)).toEqual(['my-tasks', 'my-progress-log', 'my-workload']);
  });

  it('người quản lý dự án (mức managed) thấy nhóm Nhân viên và Quản lý, chưa thấy Lãnh đạo', async () => {
    const { service } = setup({ level: 'managed' });
    const keys = (await service.catalog(actor())).items.map((item) => item.key);
    expect(keys).toEqual(expect.arrayContaining(['my-tasks', 'project-detail', 'member-progress', 'overdue-upcoming', 'by-department', 'budget-cost']));
    expect(keys).not.toContain('portfolio');
    expect(keys).not.toContain('staffing');
  });

  it('quản trị tenant, người giữ workspace.report.all hoặc quản trị dự án thấy đủ 12 báo cáo', async () => {
    for (const who of [{ isTenantAdmin: true }, { canViewAllReports: true }, { canAdminProjects: true }]) {
      const { service } = setup({ level: 'tenant' });
      expect((await service.catalog(actor(who))).items).toHaveLength(12);
    }
  });

  it('người ở mức tenant nhưng không phải quản trị / report.all vẫn không thấy nhóm Lãnh đạo', () => {
    expect(audienceAllowed(actor(), 'executive', 'tenant')).toBe(false);
    expect(audienceAllowed(actor({ canViewAllReports: true }), 'executive', 'self')).toBe(true);
    expect(audienceAllowed(actor(), 'manager', 'self')).toBe(false);
  });

  it('gọi thẳng báo cáo ngoài quyền: 403 ở server, không chỉ ẩn trên giao diện', async () => {
    const { service, data } = setup({ level: 'self' });
    await expect(service.run(actor(), 'portfolio', {})).rejects.toBeInstanceOf(ReportForbiddenError);
    await expect(service.run(actor(), 'project-detail', { projectId: 'p-1' })).rejects.toBeInstanceOf(ReportForbiddenError);
    expect(data.projects).not.toHaveBeenCalled();
  });

  it('khoá lạ: báo lỗi hợp lệ, không phải 500', async () => {
    const { service } = setup();
    await expect(service.run(actor({ isTenantAdmin: true }), 'khong-co', {})).rejects.toBeInstanceOf(WorkspaceValidationError);
  });
});

describe('cài đặt của tenant', () => {
  const admin = actor({ isTenantAdmin: true });

  it('mặc định mọi báo cáo bật, người xem theo nhóm đối tượng', async () => {
    const { service } = setup();
    const view = await service.settings(admin);
    expect(view.catalog).toHaveLength(12);
    expect(view.settings.every((setting) => setting.enabled && setting.viewers === 'default')).toBe(true);
    expect(view.canEdit).toBe(true);
  });

  it('báo cáo bị tắt biến mất khỏi danh mục và không chạy được kể cả với quản trị', async () => {
    const { service } = setup({ saved: { reports: [{ key: 'portfolio', enabled: false, viewers: 'default' }] } });
    expect((await service.catalog(admin)).items.map((item) => item.key)).not.toContain('portfolio');
    await expect(service.run(admin, 'portfolio', {})).rejects.toBeInstanceOf(ReportForbiddenError);
  });

  it('"Chỉ quản trị": nhân viên thường mất báo cáo, quản trị vẫn thấy', async () => {
    const saved = { reports: [{ key: 'my-tasks', enabled: true, viewers: 'admins' }] };
    const { service } = setup({ level: 'self', saved });
    expect((await service.catalog(actor())).items.map((item) => item.key)).not.toContain('my-tasks');
    const adminSide = setup({ level: 'self', saved });
    expect((await adminSide.service.catalog(actor({ canManage: true }))).items.map((item) => item.key)).toContain('my-tasks');
  });

  it('chỉ quản trị lưu được; lưu khoá lạ bị từ chối; dữ liệu lưu đúng khoá workspace_settings', async () => {
    const { service, settings } = setup();
    await expect(service.saveSettings(actor(), { settings: [] })).rejects.toBeInstanceOf(ReportForbiddenError);
    await expect(service.saveSettings(admin, { settings: [{ key: 'bao-cao-la' as never, enabled: true, viewers: 'default' }] })).rejects.toBeInstanceOf(WorkspaceValidationError);
    await service.saveSettings(admin, { settings: [{ key: 'staffing', enabled: false, viewers: 'admins' }, { key: 'staffing', enabled: true, viewers: 'default' }] });
    expect(settings.set).toHaveBeenCalledWith('t1', REPORT_CENTER_SETTINGS_KEY, { reports: [{ key: 'staffing', enabled: false, viewers: 'admins' }] }, 'u-minh');
  });

  it('cài đặt hỏng thì coi như mặc định', async () => {
    const { service } = setup({ saved: { reports: 'xyz' } });
    expect((await service.catalog(admin)).items).toHaveLength(12);
  });
});

describe('phạm vi dữ liệu và tiền', () => {
  it('báo cáo chi tiết dự án: chỉ truyền đúng dự án được chọn vào hàng rào phạm vi', async () => {
    const { service, customScope } = setup({ level: 'managed', scopeProjectIds: ['p-1'], managedIds: ['p-1'] });
    const doc = await service.run(actor(), 'project-detail', { projectId: 'p-1' }, 'token');
    expect(customScope).toHaveBeenCalledWith(expect.anything(), { projectIds: 'p-1' });
    expect(doc.subtitle).toContain('DA-2026-001');
  });

  it('dự án ngoài phạm vi: hàng rào trả rỗng thì báo cáo trống, không lộ dữ liệu dự án khác', async () => {
    const { service } = setup({ level: 'managed', scopeProjectIds: ['p-1'], managedIds: ['p-1'] });
    const doc = await service.run(actor(), 'project-detail', { projectId: 'p-2' }, 'token');
    expect(JSON.stringify(doc)).not.toContain('DA-2026-002');
    expect(JSON.stringify(doc)).toContain('Không tìm thấy dự án trong phạm vi bạn được xem');
  });

  it('thiếu dự án ở báo cáo chi tiết: lỗi tham số rõ ràng', async () => {
    const { service } = setup({ level: 'managed' });
    await expect(service.run(actor(), 'project-detail', {}, 'token')).rejects.toThrow('Hãy chọn dự án');
  });

  it('người chỉ quản lý p-1: tài chính chỉ truy vấn cho p-1, số tiền của dự án khác không rời CSDL', async () => {
    const { service, finanInputs, extras } = setup({ level: 'managed', managedIds: ['p-1'] });
    const doc = await service.run(actor(), 'budget-cost', {}, 'token');
    expect(finanInputs).toHaveBeenCalledWith('t1', ['p-1']);
    expect(extras.vouchers).not.toHaveBeenCalled();
    expect(JSON.stringify(doc)).not.toContain('5200000000');
  });

  it('quản trị dự án thấy tiền mọi dự án; workspace.report.all thì KHÔNG kéo theo quyền xem tiền', async () => {
    const admin = setup({ level: 'tenant' });
    await admin.service.run(actor({ canAdminProjects: true }), 'portfolio', {}, 'token');
    expect(admin.finanInputs.mock.calls[0]?.[1]).toHaveLength(8);

    const reportAll = setup({ level: 'tenant', managedIds: [] });
    const doc = await reportAll.service.run(actor({ canViewAllReports: true }), 'portfolio', {}, 'token');
    expect(reportAll.finanInputs).not.toHaveBeenCalled();
    expect(JSON.stringify(doc)).not.toContain('21100000000');
    expect(JSON.stringify(doc)).toContain('DA-2026-003');
  });

  it('tenant chặn workspace.finance.read: không ai (trừ quản trị tenant) thấy tiền', async () => {
    const blocked = setup({ level: 'tenant' });
    await blocked.service.run(actor({ canAdminProjects: true, canReadFinance: false }), 'portfolio', {}, 'token');
    expect(blocked.finanInputs).not.toHaveBeenCalled();
    const admin = setup({ level: 'tenant' });
    await admin.service.run(actor({ isTenantAdmin: true, canReadFinance: false }), 'portfolio', {}, 'token');
    expect(admin.finanInputs).toHaveBeenCalled();
  });

  it('lọc theo trạng thái, phòng ban (kể cả đơn vị con) và khách hàng chỉ thu hẹp tập dự án', async () => {
    const { service } = setup({ level: 'tenant' });
    const doc = await service.run(actor({ isTenantAdmin: true }), 'portfolio', { statuses: 'completed' }, 'token');
    const list = doc.blocks.find((block) => block.type === 'table' && block.title === 'Danh mục dự án');
    expect(list && list.type === 'table' ? list.rows.map((row) => row['code']) : []).toEqual(['DA-2026-002', 'DA-2026-004']);
    const byUnit = await service.run(actor({ isTenantAdmin: true }), 'portfolio', { unitIds: 'unit-root' }, 'token');
    const all = byUnit.blocks.find((block) => block.type === 'table' && block.title === 'Danh mục dự án');
    expect(all && all.type === 'table' ? all.rows : []).toHaveLength(8);
    const customer = await service.run(actor({ isTenantAdmin: true }), 'portfolio', { customerIds: 'c-3' }, 'token');
    const one = customer.blocks.find((block) => block.type === 'table' && block.title === 'Danh mục dự án');
    expect(one && one.type === 'table' ? one.rows.map((row) => row['code']) : []).toEqual(['DA-2026-003']);
  });

  it('không có access token: bỏ phần đọc từ module khác kèm lưu ý, báo cáo vẫn ra', async () => {
    const { service, extras } = setup({ level: 'tenant' });
    const doc = await service.run(actor({ isTenantAdmin: true }), 'portfolio', {});
    expect(extras.vouchers).not.toHaveBeenCalled();
    expect(doc.notices.join(' ')).toContain('quyền xem phiếu thu chi');
  });
});

describe('tham số', () => {
  it('ngày sai định dạng hoặc đảo ngược hoặc quá 800 ngày bị từ chối', async () => {
    const { service } = setup({ level: 'tenant' });
    const admin = actor({ isTenantAdmin: true });
    await expect(service.run(admin, 'my-progress-log', { from: '2026-13-01' })).rejects.toThrow(WorkspaceValidationError);
    await expect(service.run(admin, 'my-progress-log', { from: '06/12/2026' })).rejects.toThrow('YYYY-MM-DD');
    await expect(service.run(admin, 'my-progress-log', { from: '2026-12-10', to: '2026-12-01' })).rejects.toThrow('sau hoặc bằng');
    await expect(service.run(admin, 'my-progress-log', { from: '2020-01-01', to: '2026-12-01' })).rejects.toThrow('800 ngày');
  });

  it('báo cáo cá nhân luôn là của người gọi, dù truyền userId người khác', async () => {
    const { service, data } = setup({ level: 'tenant' });
    await service.run(actor({ isTenantAdmin: true, userId: 'u-ha' }), 'my-tasks', { userId: 'u-minh' });
    expect(data.workItems).toHaveBeenCalledWith('t1', expect.anything(), 'u-ha');
    expect(data.standaloneTasks).toHaveBeenCalledWith('t1', 'u-ha');
  });
});

describe('xuất tệp', () => {
  it.each([
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['pdf', 'application/pdf'],
    ['csv', 'text/csv; charset=utf-8'],
  ])('%s: đúng loại nội dung và tên tệp chuẩn <TênBáoCáo>_<PhạmVi>_<yyyyMMdd>', async (format, contentType) => {
    const { service, renderers } = setup({ level: 'tenant' });
    const file = await service.export(actor({ isTenantAdmin: true }), 'portfolio', {}, format, 'token');
    expect(file.contentType).toBe(contentType);
    expect(file.fileName).toBe(`TongQuanDanhMucDuAn_ToanCongTy_20261206.${format}`);
    expect(String(file.body)).toBe(`${format}:portfolio`);
    expect(renderers[format as 'xlsx'|'pdf'|'csv']).toHaveBeenCalledTimes(1);
  });

  it('tên tệp báo cáo dự án mang mã dự án', async () => {
    const { service } = setup({ level: 'managed', scopeProjectIds: ['p-1'], managedIds: ['p-1'] });
    const file = await service.export(actor(), 'project-detail', { projectId: 'p-1' }, 'xlsx', 'token');
    expect(file.fileName).toBe('ChiTietDuAn_DA-2026-001_20261206.xlsx');
  });

  it('định dạng lạ bị từ chối; xuất cũng đi qua kiểm quyền', async () => {
    const { service, renderers } = setup({ level: 'self' });
    await expect(service.export(actor(), 'my-tasks', {}, 'doc')).rejects.toBeInstanceOf(WorkspaceValidationError);
    await expect(service.export(actor(), 'portfolio', {}, 'pdf')).rejects.toBeInstanceOf(ReportForbiddenError);
    expect(renderers.pdf).not.toHaveBeenCalled();
  });

  it('thiếu workspace.report.export: không xuất được dù xem được; có quyền thì xuất và ghi nhật ký', async () => {
    const { service, renderers, store } = setup({ level: 'managed', scopeProjectIds: ['p-1'], managedIds: ['p-1'] });
    const record = jest.fn(async () => undefined);
    (store as unknown as { audit: { record: typeof record } }).audit = { record };
    await expect(
      service.export(actor({ canExportReports: false }), 'project-detail', { projectId: 'p-1' }, 'xlsx', 'token'),
    ).rejects.toBeInstanceOf(ReportForbiddenError);
    expect(renderers.xlsx).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    await service.export(actor({ canExportReports: true }), 'project-detail', { projectId: 'p-1' }, 'xlsx', 'token');
    expect(record).toHaveBeenCalledWith(
      't1',
      expect.objectContaining({ action: 'report.export', entityType: 'report', entityId: 'project-detail' }),
    );
  });

  it('Excel, CSV in đủ danh sách công việc; màn hình 40, PDF và Word 100 việc đầu; nhật ký ghi cả nội dung đã bỏ', async () => {
    const { service, renderers, data, store } = setup({ level: 'managed', scopeProjectIds: ['p-1'], managedIds: ['p-1'] });
    const record = jest.fn(async () => undefined);
    (store as unknown as { audit: { record: typeof record } }).audit = { record };
    const { rows } = await data.workItems('t1', ['p-1']);
    const task = rows.find((item) => item.itemType === 'task');
    const many = Array.from({ length: 120 }, (_, index) => ({ ...task, id: `w-${index}`, code: `W${index}`, status: 'todo' }));
    (data.workItems as jest.Mock).mockResolvedValue({ rows: many, truncated: false });
    const count = (doc: ReportDocument) => doc.blocks.flatMap((block) => (block.type === 'table' && block.title === 'Danh sách công việc' ? [block.rows.length] : []));
    const params = { projectId: 'p-1', hide: 'facts-thong-tin-chung' };
    expect(count(await service.run(actor(), 'project-detail', params, 'token'))).toEqual([40]);
    for (const format of ['xlsx', 'csv', 'docx', 'pdf'] as const) await service.export(actor(), 'project-detail', params, format, 'token');
    expect(count(renderers.xlsx.mock.calls[0][0])).toEqual([120]);
    expect(count(renderers.csv.mock.calls[0][0])).toEqual([120]);
    expect(count(renderers.pdf.mock.calls[0][0])).toEqual([100]);
    expect(count(renderers.docx.mock.calls[0][0])).toEqual([100]);
    expect(record).toHaveBeenLastCalledWith('t1', expect.objectContaining({ summary: { format: 'pdf', params } }));
  });

  it('hide: tệp chỉ còn nội dung đã chọn, xem trên màn hình vẫn đủ; bỏ hết thì báo lỗi, không dựng tệp', async () => {
    const { service, renderers } = setup({ level: 'managed', scopeProjectIds: ['p-1'], managedIds: ['p-1'] });
    const full = await service.run(actor(), 'project-detail', { projectId: 'p-1', hide: 'facts-thong-tin-chung' }, 'token');
    const sections = reportSections(full.blocks);
    expect(sections.map((section) => section.label)).toContain('Thông tin chung');
    await service.export(actor(), 'project-detail', { projectId: 'p-1', hide: 'facts-thong-tin-chung,table-chi-tiet-giai-doan.status' }, 'xlsx', 'token');
    const sent = renderers.xlsx.mock.calls[0][0];
    expect(sent.blocks).toHaveLength(full.blocks.length - 1);
    const phases = sent.blocks.find((block) => block.title === 'Chi tiết giai đoạn');
    expect(phases?.type === 'table' && phases.columns.map((column) => column.key)).toEqual(['name', 'percent', 'total', 'done', 'overdue', 'start', 'end']);
    await expect(
      service.export(actor(), 'project-detail', { projectId: 'p-1', hide: sections.map((section) => section.id).join(',') }, 'pdf', 'token'),
    ).rejects.toMatchObject({ message: 'Hãy chọn ít nhất một nội dung để xuất.' });
    expect(renderers.pdf).not.toHaveBeenCalled();
  });

  it('tên tệp an toàn: bỏ dấu và ký tự lạ', () => {
    expect(safeFileName('Báo cáo/../Đỗ Thị "Ngọc"')).toBe('Baocao..DoThiNgoc');
    expect(safeFileName('')).toBe('BaoCao');
  });
});
