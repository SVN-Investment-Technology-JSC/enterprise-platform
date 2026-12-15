import type { ReportResult, ReportSourceDescriptor, ReportSummary } from '@enterprise-platform/contracts-report';
import { chartSlices, defaultQuery, expandUnits, exportRows, filterReports, formatCell, moduleOf, withPageFilters } from './report-model';

const source: ReportSourceDescriptor = {
  key: 'hrm.trips',
  module: 'hrm',
  category: 'requests',
  label: 'Đơn công tác',
  description: '',
  pageFilters: { period: 'Thời gian', unit: true, person: 'employee' },
  fields: [
    { key: 'employee_name', label: 'Nhân viên', type: 'text' },
    { key: 'status', label: 'Trạng thái', type: 'enum', options: [{ value: 'APPROVED', label: 'Đã duyệt' }] },
    { key: 'fee', label: 'Phụ phí', type: 'money', locked: true },
  ],
};

describe('mô hình Báo cáo', () => {
  it('đơn vị chọn gồm mọi đơn vị con', () => {
    const units = [
      { id: 'cty', parentId: null },
      { id: 'mn', parentId: 'cty' },
      { id: 'tn', parentId: 'mn' },
      { id: 'mb', parentId: 'cty' },
    ];
    expect(expandUnits(['mn'], units).sort()).toEqual(['mn', 'tn']);
    expect(expandUnits([], units)).toEqual([]);
  });

  it('bộ lọc trang chỉ gắn vào nguồn nhận nó; nhân viên theo mã nhân sự hay tài khoản', () => {
    const page = { period: { from: '2026-12-01', to: '2026-12-31' }, unitIds: ['mn'], person: { userId: 'u1', employeeId: 'e1' } };
    expect(withPageFilters({ columns: ['employee_name'] }, page, source)).toEqual({
      columns: ['employee_name'],
      period: page.period,
      unitIds: ['mn'],
      personIds: ['e1'],
    });
    expect(withPageFilters({}, page, { ...source, pageFilters: { person: 'user' } })).toEqual({ personIds: ['u1'] });
    expect(withPageFilters({}, page, { ...source, pageFilters: {} })).toEqual({});
    expect(moduleOf('workspace.projects')).toBe('workspace');
  });

  it('định dạng ô: danh mục, có/không, số 10.000, ngày dd/mm/yyyy', () => {
    expect(formatCell('APPROVED', { type: 'enum', options: [{ value: 'APPROVED', label: 'Đã duyệt' }] })).toBe('Đã duyệt');
    expect(formatCell(true, { type: 'bool' })).toBe('Có');
    expect(formatCell(1234567, { type: 'money' })).toBe('1.234.567');
    expect(formatCell(2.5, { type: 'number' })).toBe('2,5');
    expect(formatCell('2026-12-14', { type: 'date' })).toBe('14/12/2026');
    expect(formatCell('2026-12-14 08:30', { type: 'datetime' })).toBe('14/12/2026 08:30');
    expect(formatCell(null, { type: 'text' })).toBe('');
  });

  it('xuất Excel giữ số là số, chữ đã định dạng; biểu đồ lấy nhóm và chỉ số đầu', () => {
    const result: ReportResult = {
      columns: [
        { key: 'unit_name', label: 'Đơn vị', type: 'text' },
        { key: 'm0', label: 'Số ngày', type: 'number' },
      ],
      rows: [
        ['Đội thí nghiệm', 12],
        [null, 3],
      ],
      truncated: false,
      scope: 'Toàn công ty',
    };
    expect(exportRows(result)).toEqual([['Đơn vị', 'Số ngày'], ['Đội thí nghiệm', 12], ['', 3]]);
    expect(chartSlices(result)).toEqual([
      { label: 'Đội thí nghiệm', value: 12 },
      { label: '(trống)', value: 3 },
    ]);
  });

  it('câu hỏi mặc định theo kiểu hiển thị, bỏ trường bị khoá, giữ điều kiện lọc', () => {
    const filters = [{ field: 'status', op: 'in' as const, value: ['APPROVED'] }];
    expect(defaultQuery('table', source)).toEqual({ columns: ['employee_name', 'status'], filters: [] });
    expect(defaultQuery('kpi', source, { filters })).toEqual({ measures: [{ agg: 'count' }], filters });
    expect(defaultQuery('bar', source)).toEqual({ groupBy: ['employee_name'], measures: [{ agg: 'count' }], filters: [] });
  });

  it('lọc danh sách theo mục bên trái và tìm không dấu', () => {
    const base = { description: '', ownerId: null, canEdit: false, canShare: false, canDelete: false, blockKinds: [], updatedAt: '' };
    const reports = [
      { ...base, id: 't', name: 'Vắng mặt và công tác', category: 'requests', ownerName: 'Mẫu', isTemplate: true, mine: false, pinned: true },
      { ...base, id: 'm', name: 'Tiến độ dự án miền Nam', category: 'workspace', ownerName: 'Tôi', isTemplate: false, mine: true, pinned: false },
      { ...base, id: 's', name: 'Giờ tăng ca', category: 'requests', ownerName: 'Chị Ý', isTemplate: false, mine: false, pinned: false },
    ] as ReportSummary[];
    expect(filterReports(reports, 'pinned', '').map((r) => r.id)).toEqual(['t']);
    expect(filterReports(reports, 'shared', '').map((r) => r.id)).toEqual(['s']);
    expect(filterReports(reports, 'requests', '').map((r) => r.id)).toEqual(['t', 's']);
    expect(filterReports(reports, 'all', 'vang mat').map((r) => r.id)).toEqual(['t']);
    expect(filterReports(reports, 'all', 'mien nam').map((r) => r.id)).toEqual(['m']);
  });
});
