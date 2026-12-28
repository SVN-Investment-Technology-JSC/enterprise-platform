import type { CustomReportDocument, ReportBundle, ReportDocument, ReportItemRow } from '@enterprise-platform/contracts-workspace';
import { ReportForbiddenError, WorkspaceValidationError } from '../../domain/workspace.error.js';
import type { WorkspaceActor } from '../workspace.application.js';
import type { WorkspaceStore } from '../workspace-store.port.js';
import { paperBlock } from './report-file.js';
import { ReportFileService } from './report-file.service.js';

const actor = (over: Partial<WorkspaceActor> = {}) => ({ tenantId: 't1', userId: 'u1', displayName: 'Phạm Thu Hà', ...over }) as WorkspaceActor;

const bundle = (over: Partial<ReportBundle> = {}): ReportBundle => ({
  scope: { level: 'managed', projectCount: 2, canSeeFinance: true },
  mine: { openItems: 0, overdueItems: 0, completedInPeriod: 0 },
  kpis: { createdItems: 6, completedItems: 4, completedOnTime: 3, completedLate: 1, openItems: 10, overdueItems: 2, completedHours: 12 },
  previous: { createdItems: 8, completedItems: 2, completedOnTime: 2, completedLate: 0, from: '2026-12-13T17:00:00.000Z', to: '2026-12-20T16:59:59.000Z' },
  trend: { granularity: 'day', buckets: [{ start: '2026-12-21', created: 2, completed: 1, missedDeadline: 0 }] },
  statusBreakdown: [{ key: 'done', count: 4 }, { key: 'todo', count: 6 }],
  priorityBreakdown: [{ key: 'high', count: 3 }],
  performance: [{ userId: 'u2', completedItems: 4, completedOnTime: 3, completedLate: 1, averageDaysLate: 2, completedHours: 12, openItems: 6, overdueItems: 1 }],
  byGroup: [{ key: '', label: '', projectCount: 2, totalItems: 14, closedItems: 4, openItems: 10, overdueItems: 2, completedInPeriod: 4, progressPercent: 40 }],
  byTag: [{ key: 'tag-1', label: 'phần mềm', projectCount: 1, totalItems: 3, closedItems: 1, openItems: 2, overdueItems: 0, completedInPeriod: 1, progressPercent: 45 }],
  projectProgress: [
    { projectId: 'p1', projectCode: 'DA-1', projectName: 'Cầu', status: 'active', progressPercent: 40, totalItems: 10, closedItems: 4, overdueItems: 2 },
    { projectId: 'p2', projectCode: 'DA-2', projectName: 'Đường', status: 'active', progressPercent: 30, totalItems: 4, closedItems: 0, overdueItems: 0 },
  ],
  workload: [{ userId: 'u2', openItems: 6, overdueItems: 1, dueThisWeek: 2, estimatedHours: 20 }],
  overdue: [{ workItemId: 'w9', code: 'CV-9', title: 'Trễ', projectCode: 'DA-1', projectName: 'Cầu', assigneeUserId: 'u2', plannedEnd: '2026-12-20', daysLate: 4, status: 'in_progress' }],
  from: '2026-12-20T17:00:00.000Z',
  to: '2026-12-27T16:59:59.000Z',
  timezone: 'Asia/Ho_Chi_Minh',
  generatedAt: '2026-12-24T08:00:00.000Z',
  ...over,
});

const item = (index: number, projectCode = 'DA-1'): ReportItemRow => ({ workItemId: `w${index}`, projectId: 'p1', projectCode, code: `CV-${index}`, title: `Việc ${index}`, assigneeUserId: 'u2', status: 'done', priority: 'high', plannedEnd: '2026-12-22' });

const customDoc = (rows: number, content = 'Đã xong'): CustomReportDocument => ({
  key: 'savina-du-an',
  title: 'Báo cáo Savina',
  subtitle: 'Phạm vi: toàn bộ dự án',
  generatedAt: '2026-12-24T08:00:00.000Z',
  blocks: [
    { type: 'kpis', screenOnly: true, items: [{ label: 'Số dự án', value: '2' }] },
    { type: 'table', title: 'Báo cáo dự án', columns: [{ key: 'name', label: 'Tên dự án' }, { key: 'content', label: 'Nội dung báo cáo', wrap: true }], rows: Array.from({ length: rows }, (_, index) => ({ name: `DA ${index}`, content })) },
  ],
});

function setup(options: { bundle?: ReportBundle; completed?: readonly ReportItemRow[]; custom?: CustomReportDocument } = {}) {
  const render = () => jest.fn(async (_doc: ReportDocument) => Buffer.from('tep'));
  const renderers = { xlsx: render(), pdf: render(), docx: render(), csv: render() };
  const record = jest.fn(async () => undefined);
  const reports = {
    bundle: jest.fn(async () => options.bundle ?? bundle()),
    items: jest.fn(async (_actor: unknown, query: { kind?: string }) => ({ items: query.kind === 'completed' ? (options.completed ?? [item(1), item(2, 'DA-2')]) : [], truncated: false })),
    levelOf: jest.fn(async () => 'tenant' as const),
  };
  const custom = { run: jest.fn(async () => options.custom ?? customDoc(3)) };
  const directory = { list: jest.fn(async () => ({ people: [{ userId: 'u2', displayName: 'Lê Quang Minh', unitNames: [] }], orgNodes: [{ id: 'o', kind: 'unit', name: 'Công ty A' }], degraded: false })) };
  const option = (key: string, label: string) => ({ key, label });
  const labels = { settings: jest.fn(async () => ({ workItemStatuses: [option('todo', 'Chưa làm'), option('done', 'Hoàn thành')], projectStatuses: [option('active', 'Đang chạy')], priorities: [option('high', 'Cao')] })) };
  const service = new ReportFileService({ audit: { record } } as unknown as WorkspaceStore, reports as never, custom as never, directory as never, labels as never, renderers);
  return { service, renderers, record, reports, custom };
}

const table = (doc: ReportDocument | undefined, title: string) => {
  const block = doc?.blocks.find((entry) => entry.title === title);
  if (block?.type !== 'table') throw new Error(`Thiếu bảng ${title}`);
  return block;
};

describe('ReportFileService: báo cáo chuẩn', () => {
  it('dựng tệp theo kỳ, gộp nhiều dự án, dùng tên thật và nhãn của tenant', async () => {
    const { service, renderers, reports } = setup();
    const query = { from: 'a', to: 'b', projectIds: 'p1,p2', tagIds: 'tag-1', groups: '__none__' };
    const file = await service.exportStandard(actor(), query, 'xlsx');
    expect(file.fileName).toBe('BaoCaoChuan_20261221_20261227_20261224.xlsx');
    expect(reports.bundle).toHaveBeenCalledWith(expect.anything(), query, { overdueLimit: 5000 });
    expect(reports.items).toHaveBeenCalledWith(expect.anything(), { ...query, kind: 'completed' }, 5000);
    const doc = renderers.xlsx.mock.calls[0]?.[0];
    expect(doc?.header).toMatchObject({
      company: 'Công ty A',
      periodText: '21/12/2026 – 27/12/2026',
      filters: [{ label: 'Dự án', value: '2 dự án đã chọn' }, { label: 'Nhóm dự án', value: 'Chưa phân nhóm' }, { label: 'Nhãn dự án', value: 'phần mềm' }],
    });
    expect(table(doc, 'Việc hoàn thành trong kỳ').rows.map((row) => [row['project'], row['who'], row['status']])).toEqual([
      ['DA-1', 'Lê Quang Minh', { v: 'Hoàn thành', tone: 'good' }],
      ['DA-2', 'Lê Quang Minh', { v: 'Hoàn thành', tone: 'good' }],
    ]);
    expect(table(doc, 'Theo nhóm dự án').rows[0]?.['name']).toBe('Chưa phân nhóm');
    const status = doc?.blocks.find((block) => block.title === 'Công việc theo trạng thái');
    expect(status?.type === 'chart' && status.labels).toEqual(['Chưa làm', 'Hoàn thành']);
  });

  it('không có việc hoàn thành thì tỉ lệ đúng hạn để gạch, không phải 0%', async () => {
    const empty = bundle({ kpis: { ...bundle().kpis, completedItems: 0, completedOnTime: 0, completedLate: 0 } });
    const { service, renderers } = setup({ bundle: empty });
    await service.exportStandard(actor(), {}, 'pdf');
    const kpis = renderers.pdf.mock.calls[0]?.[0].blocks[0];
    expect(kpis?.type === 'kpis' && kpis.items.find((entry) => entry.label === 'Tỉ lệ đúng hạn')?.value).toBe('–');
  });

  it('PDF, Word 100 dòng kèm ghi chú; Excel, CSV đủ', async () => {
    const { service, renderers } = setup({ completed: Array.from({ length: 120 }, (_, index) => item(index)) });
    for (const format of ['xlsx', 'csv', 'pdf', 'docx'] as const) {
      await service.exportStandard(actor(), {}, format);
      const block = table(renderers[format].mock.calls[0]?.[0], 'Việc hoàn thành trong kỳ');
      const paper = format === 'pdf' || format === 'docx';
      expect(block.rows).toHaveLength(paper ? 100 : 120);
      expect(block.note).toBe(paper ? 'Chỉ hiện 100 dòng đầu trong 120 dòng. Xuất Excel để có đủ.' : undefined);
    }
  });

  it('hide bỏ đúng phần, cột; mã khớp danh sách nội dung; bỏ hết thì báo lỗi', async () => {
    const { service, renderers } = setup();
    const { sections } = await service.standardSections(actor(), {});
    const progress = sections.find((section) => section.label === 'Tiến độ dự án');
    const status = progress?.fields.find((field) => field.label === 'Trạng thái');
    const trend = sections.find((section) => section.label === 'Xu hướng');
    await service.exportStandard(actor(), { hide: `${trend?.id},${status?.id}` }, 'docx');
    const doc = renderers.docx.mock.calls[0]?.[0];
    expect(doc?.blocks).toHaveLength(sections.length - 1);
    expect(table(doc, 'Tiến độ dự án').columns.map((column) => column.key)).not.toContain('status');
    await expect(service.exportStandard(actor(), { hide: sections.map((section) => section.id).join(',') }, 'pdf')).rejects.toBeInstanceOf(WorkspaceValidationError);
  });

  it('phần tài chính chỉ có khi server trả số tiền', async () => {
    const finance = { projectCount: 2, contractValue: 1e9, budget: 0, actualCost: 0, forecastCost: 0, profit: 0, profitMargin: null };
    const titles = async (value: ReportBundle) => (await setup({ bundle: value }).service.standardSections(actor(), {})).sections.map((section) => section.label);
    expect(await titles(bundle())).not.toContain('Tài chính tổng hợp');
    expect(await titles(bundle({ finance }))).toContain('Tài chính tổng hợp');
  });

  it('thiếu quyền xuất thì 403, không đọc dữ liệu; có quyền thì ghi nhật ký', async () => {
    const { service, reports, record } = setup();
    await expect(service.exportStandard(actor({ canExportReports: false }), {}, 'xlsx')).rejects.toBeInstanceOf(ReportForbiddenError);
    await expect(service.exportStandard(actor(), {}, 'doc')).rejects.toBeInstanceOf(WorkspaceValidationError);
    expect(reports.bundle).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    await service.exportStandard(actor({ canExportReports: true }), { userId: 'u2' }, 'pdf');
    expect(record).toHaveBeenCalledWith('t1', expect.objectContaining({ action: 'report.export', entityId: 'standard', summary: { format: 'pdf', params: { userId: 'u2' } } }));
  });
});

describe('ReportFileService: báo cáo riêng', () => {
  it('chuyển đúng khoá, bộ lọc; bỏ số liệu chỉ xem trên màn hình; ghi nhật ký', async () => {
    const { service, renderers, custom, record } = setup();
    const file = await service.exportCustom(actor(), 'savina-du-an', { latest: '1' }, 'pdf');
    expect(file.fileName).toMatch(/^BaocaoSavina_\d{8}\.pdf$/);
    expect(custom.run).toHaveBeenCalledWith(expect.anything(), 'savina-du-an', { latest: '1' });
    const doc = renderers.pdf.mock.calls[0]?.[0];
    expect(doc?.blocks.map((block) => block.type)).toEqual(['table']);
    expect(doc?.subtitle).toBe('Phạm vi: toàn bộ dự án');
    expect(record).toHaveBeenCalledWith('t1', expect.objectContaining({ entityId: 'custom:savina-du-an' }));
  });

  it('thiếu quyền xuất hoặc báo cáo chưa bật thì không dựng tệp', async () => {
    const { service, renderers, custom } = setup();
    await expect(service.exportCustom(actor({ canExportReports: false }), 'savina-du-an', {}, 'pdf')).rejects.toBeInstanceOf(ReportForbiddenError);
    expect(custom.run).not.toHaveBeenCalled();
    custom.run.mockRejectedValueOnce(new WorkspaceValidationError('chưa được bật'));
    await expect(service.exportCustom(actor(), 'x', {}, 'pdf')).rejects.toThrow('chưa được bật');
    expect(renderers.pdf).not.toHaveBeenCalled();
  });
});

describe('paperBlock', () => {
  it('rút gọn ô quá dài hoặc quá nhiều dòng chữ, có ghi chú; bảng vừa thì giữ nguyên', () => {
    const block = (content: string) => ({ type: 'table' as const, columns: [{ key: 'content', label: 'Nội dung' }], rows: [{ content }] });
    const short = block('Ngắn');
    expect(paperBlock(short)).toBe(short);
    for (const long of ['a'.repeat(5000), 'dòng\n'.repeat(60)]) {
      const result = paperBlock(block(long));
      const text = result.type === 'table' ? String(result.rows[0]?.['content']) : '';
      expect(text.length).toBeLessThanOrEqual(901);
      expect(text.split('\n').length).toBeLessThanOrEqual(20);
      expect(text.endsWith('…')).toBe(true);
      expect(result.type === 'table' && result.note).toBe('Ô chữ quá dài đã được rút gọn. Xuất Excel để có đủ.');
    }
  });
});
