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

function setup(rows: readonly ProjectChatReportRow[], over: Partial<CustomReportContext> = {}) {
  const projectChatMessages = jest.fn(async () => rows);
  const context: CustomReportContext = {
    actor: { tenantId: 't1', userId: 'me' } as WorkspaceActor,
    store: { report: { projectChatMessages } } as unknown as WorkspaceStore,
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
  return { context, projectChatMessages };
}

const table = (doc: CustomReportDocument) => doc.blocks.find((block) => block.type === 'table') as Extract<CustomReportDocument['blocks'][number], { type: 'table' }>;

describe('Báo cáo Savina (theo form mẫu)', () => {
  it('đăng ký đúng: lấy cả dự án huỷ, các ô lọc theo form (dự án, phân loại, trạng thái, nhân viên, mới nhất)', () => {
    expect(savinaProjectReport.key).toBe('savina-du-an');
    expect(savinaProjectReport.includeCancelled).toBe(true);
    expect(savinaProjectReport.filters).toEqual(['project', 'projectType', 'projectStatus', 'person', 'latestOnly']);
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
    const doc = await savinaProjectReport.run(context, { statuses: 'active, cancelled', latest: '1', groups: 'Dịch vụ Thí nghiệm' });
    expect(projectChatMessages).toHaveBeenCalledWith('t1', {
      projectIds: ['p1', 'p2'],
      timezone: 'Asia/Ho_Chi_Minh',
      fromDay: '2026-11-01',
      toDay: '2026-12-04',
      statuses: ['active', 'cancelled'],
      senderUserId: 'u-sender',
      limit: SAVINA_REPORT_MAX_ROWS + 1,
      latestOnly: true,
    });
    expect(doc.subtitle).toBe(
      'Ngày báo cáo: 01/11/2026 – 04/12/2026 · Phân loại: Dịch vụ Thí nghiệm · Trạng thái: Đang thực hiện, Hủy · Mỗi dự án chỉ lấy báo cáo mới nhất trong kỳ',
    );
    // Không có điều kiện thì không có dòng điều kiện thừa; không gửi người nhắn khi không lọc.
    const none = setup([]);
    await savinaProjectReport.run(none.context, {});
    expect(none.projectChatMessages).toHaveBeenCalledWith('t1', expect.not.objectContaining({ senderUserId: expect.anything() }));
    expect(none.projectChatMessages.mock.calls[0]).toBeDefined();
    expect((await savinaProjectReport.run(none.context, {})).subtitle).toBe('Ngày báo cáo: 01/11/2026 – 04/12/2026');
  });

  it('thiếu tên người / phòng ban / giá trị: để trống, không vỡ; tin chỉ có tệp đính kèm hiện "(Tệp đính kèm)"', async () => {
    const { context } = setup(
      [row({ senderUserId: null, projectCreatedBy: 'u-la', projectOrgUnitId: null, contractValue: null, body: '   ', hasAttachment: true, projectStatus: 'khac' })],
    );
    const [only] = table(await savinaProjectReport.run(context, {})).rows;
    expect(only).toMatchObject({ reporter: '', creator: '', unit: '', value: null, content: '(Tệp đính kèm)', status: 'khac' });
  });

  it('số liệu phụ chỉ hiện trên màn hình (không vào Excel): số báo cáo, số dự án, số nhân viên', async () => {
    const { context } = setup([row({ messageId: 'a' }), row({ messageId: 'b' }), row({ messageId: 'c', projectId: 'p2', senderUserId: 'u-x' })]);
    const kpis = (await savinaProjectReport.run(context, {})).blocks[0];
    expect(kpis).toMatchObject({ type: 'kpis', screenOnly: true });
    expect((kpis as unknown as { items: { value: string }[] }).items.map((item) => item.value)).toEqual(['3', '2', '2']);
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
});
