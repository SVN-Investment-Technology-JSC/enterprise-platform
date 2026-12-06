import type { CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import type { WorkspaceActor } from '../workspace.application.js';
import type { ProjectChatReportRow, WorkspaceStore } from '../workspace-store.port.js';
import type { CustomReportContext } from './custom-report.provider.js';
import { formatReportDateTime, savinaProjectReport, SAVINA_REPORT_MAX_ROWS } from './savina-du-an.report.js';

const row = (over: Partial<ProjectChatReportRow> = {}): ProjectChatReportRow => ({
  messageId: 'm1',
  createdAt: '2026-12-04T09:25:17.330Z',
  projectId: 'p1',
  projectCode: 'DA-IMP-598',
  projectName: 'Cung cấp vật tư cho SP Group',
  projectType: 'Bán hàng ngoài EVN',
  projectStatus: 'active',
  contractValue: 693503400,
  projectCreatedBy: 'u-creator',
  projectOrgUnitId: 'o1',
  senderUserId: 'u-sender',
  body: 'Cập nhật dự án ngày 04/12/2026:\r\n- Thanh toán: Khách tạm ứng',
  hasAttachment: false,
  ...over,
});

function setup(rows: readonly ProjectChatReportRow[], over: Partial<CustomReportContext> = {}, managed: readonly string[] = []) {
  const projectChatMessages = jest.fn(async () => rows);
  const scopedProjectIds = jest.fn(async () => managed);
  const context: CustomReportContext = {
    actor: { tenantId: 't1', userId: 'me', isTenantAdmin: true } as WorkspaceActor,
    store: { report: { projectChatMessages, scopedProjectIds } } as unknown as WorkspaceStore,
    timezone: 'Asia/Ho_Chi_Minh',
    today: '2026-12-04',
    fromDay: '2026-11-01',
    toDay: '2026-12-04',
    projectIds: ['p1', 'p2'],
    level: 'tenant',
    people: new Map([['u-creator', 'Nguyễn Thị Diễm My'], ['u-sender', 'Hà Nguyên Hoàng']]),
    orgUnits: new Map([['o1', 'Văn Phòng Đại diện miền Nam']]),
    projectStatusLabels: new Map([['active', 'Đang thực hiện'], ['cancelled', 'Hủy']]),
    ...over,
  };
  return { context, projectChatMessages, scopedProjectIds };
}

const table = (doc: CustomReportDocument) => doc.blocks.find((block) => block.type === 'table') as Extract<CustomReportDocument['blocks'][number], { type: 'table' }>;

describe('Báo cáo Savina (theo form mẫu)', () => {
  it('đăng ký đúng: lấy cả dự án huỷ, mặc định dự án đang chạy, hai thanh kỳ (ngày nhắn tin + kỳ dự án) và các ô lọc theo form', () => {
    expect(savinaProjectReport.key).toBe('savina-du-an');
    expect(savinaProjectReport.includeCancelled).toBe(true);
    expect(savinaProjectReport.defaultStatus).toBe('active');
    expect(savinaProjectReport.periodLabel).toBe('Ngày nhắn tin báo cáo');
    expect(savinaProjectReport.filters).toEqual(['project', 'projectPeriod', 'projectType', 'projectStatus', 'person', 'latestOnly']);
  });

  it('cột đúng form mẫu (bỏ "Dòng tiền", có "Giá trị hợp đồng") và mỗi tin nhắn là một dòng đủ thông tin', async () => {
    const { context } = setup([row()]);
    const doc = await savinaProjectReport.run(context, {});
    const t = table(doc);
    expect(t.columns.map((column) => column.label)).toEqual([
      'Tên dự án', 'Mã dự án', 'Trạng thái', 'Người tạo', 'Phân loại dự án', 'Giá trị hợp đồng',
      'Nhân viên báo cáo', 'Ngày báo cáo', 'Nội dung báo cáo', 'Phòng ban phụ trách',
    ]);
    expect(t.columns.some((column) => /dòng tiền/i.test(column.label))).toBe(false);
    expect(t.rows).toEqual([
      {
        name: 'Cung cấp vật tư cho SP Group',
        code: 'DA-IMP-598',
        status: 'Đang thực hiện',
        creator: 'Nguyễn Thị Diễm My',
        group: 'Bán hàng ngoài EVN',
        value: 693503400,
        reporter: 'Hà Nguyên Hoàng',
        reportedAt: '04/12/2026 16:25',
        content: 'Cập nhật dự án ngày 04/12/2026:\n- Thanh toán: Khách tạm ứng',
        unit: 'Văn Phòng Đại diện miền Nam',
      },
    ]);
    // Cột nội dung dài xuống dòng trong ô; cột giá trị là tiền, căn phải.
    expect(t.columns.find((column) => column.key === 'content')).toMatchObject({ wrap: true });
    expect(t.columns.find((column) => column.key === 'value')).toMatchObject({ format: 'money', align: 'right' });
  });

  it('"Ngày báo cáo" là ngày nhắn tin theo múi giờ tenant, không phải giờ UTC', () => {
    expect(formatReportDateTime('2026-12-03T17:30:00Z', 'Asia/Ho_Chi_Minh')).toBe('04/12/2026 00:30');
    expect(formatReportDateTime('2026-12-03T17:30:00Z', 'UTC')).toBe('03/12/2026 17:30');
  });

  it('chuyển đúng bộ lọc cho truy vấn: kỳ, phạm vi dự án, trạng thái, người nhắn, "mới nhất"', async () => {
    const { context, projectChatMessages } = setup([], { userId: 'u-sender' });
    const doc = await savinaProjectReport.run(context, {
      statuses: 'active, cancelled',
      latest: '1',
      groups: 'Dịch vụ Thí nghiệm',
      projectFrom: '2026-01-01',
      projectTo: '2026-12-31',
    });
    expect(projectChatMessages).toHaveBeenCalledWith('t1', {
      projectIds: ['p1', 'p2'],
      timezone: 'Asia/Ho_Chi_Minh',
      fromDay: '2026-11-01',
      toDay: '2026-12-04',
      statuses: ['active', 'cancelled'],
      projectFromDay: '2026-01-01',
      projectToDay: '2026-12-31',
      senderUserId: 'u-sender',
      limit: SAVINA_REPORT_MAX_ROWS + 1,
      latestOnly: true,
    });
    expect(doc.subtitle).toBe(
      'Phạm vi: toàn bộ dự án · Ngày nhắn tin báo cáo: 01/11/2026 – 04/12/2026 · Dự án thực hiện trong kỳ: 01/01/2026 – 31/12/2026 · Phân loại: Dịch vụ Thí nghiệm · Trạng thái dự án: Đang thực hiện, Hủy · Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ',
    );
    // Không có điều kiện thì không có dòng điều kiện thừa; không gửi người nhắn khi không lọc.
    const none = setup([]);
    await savinaProjectReport.run(none.context, {});
    expect(none.projectChatMessages).toHaveBeenCalledWith('t1', expect.not.objectContaining({ senderUserId: expect.anything() }));
    expect(none.projectChatMessages.mock.calls[0]).toBeDefined();
    expect((await savinaProjectReport.run(none.context, {})).subtitle).toBe('Phạm vi: toàn bộ dự án · Ngày nhắn tin báo cáo: 01/11/2026 – 04/12/2026');
    // Ngày kỳ dự án sai định dạng thì bỏ qua (không gửi xuống truy vấn).
    await savinaProjectReport.run(none.context, { projectFrom: 'hôm qua', projectTo: '31/12/2026' });
    expect((none.projectChatMessages.mock.calls.at(-1) as unknown[] | undefined)?.[1]).not.toHaveProperty('projectFromDay');
    expect((none.projectChatMessages.mock.calls.at(-1) as unknown[] | undefined)?.[1]).not.toHaveProperty('projectToDay');
  });

  it('thiếu tên người / phòng ban / giá trị: để trống, không vỡ; tin chỉ có tệp đính kèm hiện "(Tệp đính kèm)"', async () => {
    const { context } = setup(
      [row({ senderUserId: null, projectCreatedBy: 'u-la', projectOrgUnitId: null, contractValue: null, body: '   ', hasAttachment: true, projectStatus: 'khac' })],
    );
    const [only] = table(await savinaProjectReport.run(context, {})).rows;
    expect(only).toMatchObject({ reporter: '', creator: '', unit: '', value: null, content: '(Tệp đính kèm)', status: 'khac' });
  });

  it('dự án không có tin trong kỳ vẫn là một dòng, ô tin để trống; số liệu phụ chỉ hiện trên màn hình và đếm cả dự án chưa báo cáo', async () => {
    const blank = row({ messageId: null, createdAt: null, senderUserId: null, body: '', projectId: 'p3', projectCode: 'DA-3' });
    const { context } = setup([
      row({ messageId: 'a' }),
      row({ messageId: 'b' }),
      row({ messageId: 'c', projectId: 'p2', projectCode: 'DA-2', senderUserId: 'u-x' }),
      blank,
    ]);
    const doc = await savinaProjectReport.run(context, {});
    const kpis = doc.blocks[0];
    expect(kpis).toMatchObject({ type: 'kpis', screenOnly: true });
    const items = (kpis as unknown as { items: { label: string; value: string; tone?: string }[] }).items;
    // 3 dự án; 2 có báo cáo; 1 chưa; 3 tin; 2 nhân viên.
    expect(items.map((item) => [item.label, item.value])).toEqual([
      ['Số dự án', '3'],
      ['Dự án có báo cáo trong kỳ', '2'],
      ['Dự án chưa báo cáo trong kỳ', '1'],
      ['Số tin báo cáo', '3'],
      ['Số nhân viên báo cáo', '2'],
    ]);
    expect(items[2].tone).toBe('warn');
    const last = table(doc).rows.at(-1);
    expect(last).toMatchObject({ code: 'DA-3', reporter: '', reportedAt: '', content: '' });
  });

  it('quá nhiều dòng: cắt ở trần và báo cách thu hẹp bộ lọc', async () => {
    const many = Array.from({ length: SAVINA_REPORT_MAX_ROWS + 1 }, (_, index) => row({ messageId: `m${index}` }));
    const t = table(await savinaProjectReport.run(setup(many).context, {}));
    expect(t.rows).toHaveLength(SAVINA_REPORT_MAX_ROWS);
    expect(t.note).toContain('Thu hẹp');
    expect(table(await savinaProjectReport.run(setup([row()]).context, {})).note).toBeUndefined();
  });

  it('ô quá dài được cắt để không vượt giới hạn của Excel', async () => {
    const [only] = table(await savinaProjectReport.run(setup([row({ body: 'x'.repeat(40_000) })]).context, {})).rows;
    expect(String(only['content']).length).toBeLessThanOrEqual(32_001);
  });

  describe('Giá trị hợp đồng theo quyền tài chính', () => {
    const member = { tenantId: 't1', userId: 'me', isTenantAdmin: false } as WorkspaceActor;
    const twoProjects = [row(), row({ messageId: 'm2', projectId: 'p2', projectCode: 'DA-2', contractValue: 1_000_000 })];

    it('quản trị tenant thấy giá trị mọi dự án', async () => {
      const { context, scopedProjectIds } = setup(twoProjects);
      const t = table(await savinaProjectReport.run(context, {}));
      expect(t.columns.some((column) => column.key === 'value')).toBe(true);
      expect(t.rows.map((r) => r['value'])).toEqual([693503400, 1_000_000]);
      expect(scopedProjectIds).not.toHaveBeenCalled();
    });

    it('người xem toàn bộ báo cáo nhưng chỉ quản lý một dự án: chỉ thấy giá trị dự án đó', async () => {
      const { context, scopedProjectIds } = setup(twoProjects, { actor: { ...member, canViewAllReports: true } }, ['p2']);
      const t = table(await savinaProjectReport.run(context, {}));
      expect(t.rows.map((r) => r['value'])).toEqual([null, 1_000_000]);
      expect(scopedProjectIds).toHaveBeenCalledWith('t1', { level: 'managed', userId: 'me' });
    });

    it('không quản lý dự án nào trong bảng: bỏ hẳn cột Giá trị hợp đồng', async () => {
      const { context } = setup(twoProjects, { actor: { ...member, canViewAllReports: true } }, ['p9']);
      const t = table(await savinaProjectReport.run(context, {}));
      expect(t.columns.some((column) => column.key === 'value')).toBe(false);
      expect(t.rows.every((r) => r['value'] === null)).toBe(true);
    });

    it('tenant chặn quyền xem tài chính: không thấy giá trị kể cả dự án mình quản lý', async () => {
      const { context, scopedProjectIds } = setup(twoProjects, { actor: { ...member, canReadFinance: false } }, ['p1', 'p2']);
      const t = table(await savinaProjectReport.run(context, {}));
      expect(t.columns.some((column) => column.key === 'value')).toBe(false);
      expect(scopedProjectIds).not.toHaveBeenCalled();
    });
  });
});
