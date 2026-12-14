/** @jest-environment jsdom */
import { REPORT_TEMPLATES, type ReportDetail, type ReportQuery, type ReportSummary } from '@enterprise-platform/contracts-report';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReportScreen } from './report-screen';

jest.mock('@enterprise-platform/feature-module-shell', () => ({
  BarChart: ({ slices }: { slices: { label: string; value: number }[] }) => (
    <ul aria-label="Biểu đồ cột">
      {slices.map((s) => (
        <li key={s.label}>{`${s.label}: ${s.value}`}</li>
      ))}
    </ul>
  ),
  DonutChart: () => <div aria-label="Biểu đồ tròn" />,
}));

const mockTemplate = REPORT_TEMPLATES[0];
const mockSummary = (over: Partial<ReportSummary>): ReportSummary => ({
  id: mockTemplate.id,
  name: mockTemplate.name,
  description: mockTemplate.description,
  category: mockTemplate.category,
  ownerId: null,
  ownerName: 'Mẫu hệ thống',
  isTemplate: true,
  mine: false,
  canEdit: false,
  canShare: false,
  canDelete: false,
  pinned: false,
  blockKinds: ['kpi', 'table', 'bar'],
  updatedAt: '2026-12-14T00:00:00.000Z',
  ...over,
});
const mockRuns: ReportQuery[] = [];

jest.mock('./report-api', () => ({
  reportApi: {
    capabilities: jest.fn(async () => ({ canCreate: true, canShare: true, canExport: true, canManage: false, sourceModules: ['hrm'] })),
    options: jest.fn(async () => ({
      units: [
        { id: 'cty', name: 'Công ty', parentId: null, path: 'Công ty' },
        { id: 'mn', name: 'VPĐD miền Nam', parentId: 'cty', path: 'Công ty › VPĐD miền Nam' },
        { id: 'tn', name: 'Đội thí nghiệm', parentId: 'mn', path: 'Công ty › VPĐD miền Nam › Đội thí nghiệm' },
      ],
      people: [],
      roles: [],
    })),
    sources: jest.fn(async () => [
      {
        key: 'hrm.whereabouts',
        module: 'hrm',
        category: 'requests',
        label: 'Vắng mặt và công tác',
        description: '',
        pageFilters: { period: 'Thời gian vắng', unit: true, person: 'employee' },
        fields: [
          { key: 'employee_name', label: 'Nhân viên', type: 'text' },
          { key: 'unit_name', label: 'Đơn vị', type: 'text' },
        ],
      },
    ]),
    list: jest.fn(async () => [
      mockSummary({}),
      mockSummary({ id: 'r1', description: '', name: 'Tiến độ dự án miền Nam', category: 'workspace', isTemplate: false, mine: true, ownerName: 'Tôi' }),
    ]),
    detail: jest.fn(async (id: string): Promise<ReportDetail> => ({ ...mockSummary({ id }), body: mockTemplate.body, shares: [] })),
    run: jest.fn(async (_source: unknown, query: ReportQuery) => {
      mockRuns.push(query);
      if (query.measures && !query.groupBy?.length)
        return { columns: [{ key: 'm0', label: 'Số dòng', type: 'number' }], rows: [[2]], truncated: false, scope: 'Theo nhánh được cấp' };
      if (query.groupBy?.length)
        return {
          columns: [
            { key: 'unit_name', label: 'Đơn vị', type: 'text' },
            { key: 'm0', label: 'Số người', type: 'number' },
          ],
          rows: [['Đội thí nghiệm', 2]],
          truncated: false,
          scope: 'Theo nhánh được cấp',
        };
      return {
        columns: [
          { key: 'employee_name', label: 'Nhân viên', type: 'text' },
          { key: 'from_date', label: 'Từ ngày', type: 'date' },
        ],
        rows: [['Lê Văn An', '2026-12-14']],
        truncated: false,
        scope: 'Theo nhánh được cấp',
      };
    }),
  },
}));

beforeEach(() => {
  mockRuns.length = 0;
  window.history.replaceState(null, '', '/reports');
});

describe('ứng dụng Báo cáo', () => {
  it('danh sách xếp theo phân hệ, tìm không dấu, mẫu hệ thống có sẵn', async () => {
    render(<ReportScreen />);
    expect(await screen.findByText('Vắng mặt và công tác')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Nhóm báo cáo' });
    fireEvent.click(within(nav).getByText('Dự án & Công việc'));
    expect(screen.queryByText('Vắng mặt và công tác')).toBeNull();
    expect(screen.getByText('Tiến độ dự án miền Nam')).toBeTruthy();
    fireEvent.click(within(nav).getByText('Tất cả'));
    fireEvent.change(screen.getByPlaceholderText(/Tìm báo cáo/), { target: { value: 'vang mat' } });
    expect(screen.getByText('Vắng mặt và công tác')).toBeTruthy();
    expect(screen.queryByText('Tiến độ dự án miền Nam')).toBeNull();
  });

  it('mở báo cáo: chạy mọi khối với kỳ hôm nay, hiện thẻ số, bảng (ngày dd/mm/yyyy), biểu đồ và phạm vi của người xem', async () => {
    render(<ReportScreen />);
    fireEvent.click(await screen.findByText('Vắng mặt và công tác'));
    await waitFor(() => expect(screen.getByText('Phạm vi: Theo nhánh được cấp')).toBeTruthy());
    expect(screen.getByText('Đang công tác')).toBeTruthy();
    expect(screen.getAllByText('2').length).toBeGreaterThan(0);
    expect(await screen.findByText('14/12/2026')).toBeTruthy();
    expect(screen.getByLabelText('Biểu đồ cột').textContent).toContain('Đội thí nghiệm: 2');
    expect(mockRuns.length).toBe(mockTemplate.body.blocks.length);
    expect(mockRuns.every((q) => q.period?.from && q.period.from === q.period.to)).toBe(true);
    expect(window.location.search).toBe(`?r=${mockTemplate.id}`);
    // Mẫu hệ thống: không sửa, không xoá; được nhân bản và xuất Excel.
    expect(screen.queryByRole('button', { name: /Sửa/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Nhân bản/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Xuất Excel/ })).toBeTruthy();
  });
});
