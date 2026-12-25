import type { ReportCenterCatalogItem, ReportColumn, ReportRow } from '@enterprise-platform/contracts-workspace';
import { centerPeriodRange, emptyForm, formToParams, groupByAudience, missingRequired, sortReportRows } from './report-center-model';

const item = (over: Partial<ReportCenterCatalogItem>): ReportCenterCatalogItem => ({
  key: 'my-tasks', name: 'n', description: 'd', audience: 'staff', params: [], required: [], hasMoney: false, formats: ['xlsx', 'pdf', 'docx', 'csv'], ...over,
});

describe('thư viện báo cáo', () => {
  it('nhóm theo đối tượng đúng thứ tự nhân viên, quản lý, lãnh đạo; bỏ nhóm rỗng', () => {
    const groups = groupByAudience([item({ key: 'portfolio', audience: 'executive' }), item({ key: 'my-tasks' }), item({ key: 'project-detail', audience: 'manager' })]);
    expect(groups.map((group) => group.audience)).toEqual(['staff', 'manager', 'executive']);
    expect(groupByAudience([item({})]).map((group) => group.audience)).toEqual(['staff']);
    expect(groupByAudience([])).toEqual([]);
  });
});

describe('kỳ chọn nhanh', () => {
  const day = new Date(2026, 11, 6); // thứ Bảy 06/12/2026
  it('tuần (từ thứ Hai), tháng, tháng trước, quý, năm', () => {
    expect(centerPeriodRange('week', day)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(centerPeriodRange('month', day)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(centerPeriodRange('lastMonth', day)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(centerPeriodRange('quarter', day)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(centerPeriodRange('year', day)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(centerPeriodRange('lastMonth', new Date(2026, 0, 15))).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });
});

describe('form tham số', () => {
  const day = new Date(2026, 11, 6);
  it('kỳ mặc định theo báo cáo: việc của tôi không giới hạn kỳ, doanh thu cả năm, nhật ký tháng này', () => {
    expect(formToParams(emptyForm('my-tasks', day), day)).toEqual({ granularity: 'month' });
    expect(formToParams(emptyForm('revenue-collection', day), day)).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
    expect(formToParams(emptyForm('my-progress-log', day), day)).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('danh sách gửi dạng chuỗi cách nhau dấu phẩy; tuỳ chọn dùng ngày đã nhập', () => {
    const form = { ...emptyForm('member-progress', day), preset: 'custom' as const, customFrom: '2026-10-01', customTo: '2026-10-31', projectIds: ['a', 'b'], unitIds: ['u'], taskStatuses: ['done', 'todo'], userId: 'x' };
    expect(formToParams(form, day)).toEqual({ from: '2026-10-01', to: '2026-10-31', projectIds: 'a,b', unitIds: 'u', taskStatuses: 'done,todo', userId: 'x', granularity: 'month' });
  });

  it('báo cáo chi tiết dự án bắt buộc chọn dự án; kỳ đảo ngược bị chặn', () => {
    const detail = item({ key: 'project-detail', params: ['project'], required: ['project'] });
    expect(missingRequired(detail, emptyForm('project-detail', day))).toContain('chọn dự án');
    expect(missingRequired(detail, { ...emptyForm('project-detail', day), projectId: 'p' })).toBeUndefined();
    expect(missingRequired(item({}), { ...emptyForm('my-tasks', day), preset: 'custom', customFrom: '2026-12-10', customTo: '2026-12-01' })).toContain('sau hoặc bằng');
  });
});

describe('sắp xếp bảng', () => {
  const rows: ReportRow[] = [
    { name: 'Đỗ Thị Ngọc', n: 3, d: '2026-12-01', t: { v: 'x', tone: 'bad' } },
    { name: 'Vũ Đức Anh', n: null, d: null, t: null },
    { name: 'Ân Nguyễn', n: 12, d: '2026-01-15', t: 'a' },
  ];
  const col = (key: string, format?: ReportColumn['format']): ReportColumn => ({ key, label: key, ...(format ? { format } : {}) });

  it('số theo giá trị (không theo chữ), ô trống luôn xuống cuối ở cả hai chiều', () => {
    expect(sortReportRows(rows, col('n', 'number'), 'asc').map((row) => row['n'])).toEqual([3, 12, null]);
    expect(sortReportRows(rows, col('n', 'number'), 'desc').map((row) => row['n'])).toEqual([12, 3, null]);
  });

  it('chữ theo bảng chữ cái tiếng Việt; ngày theo thời gian', () => {
    expect(sortReportRows(rows, col('name'), 'asc').map((row) => row['name'])).toEqual(['Ân Nguyễn', 'Đỗ Thị Ngọc', 'Vũ Đức Anh']);
    expect(sortReportRows(rows, col('d', 'date'), 'asc').map((row) => row['d'])).toEqual(['2026-01-15', '2026-12-01', null]);
  });

  it('không làm đổi mảng gốc; ô có màu sắp theo giá trị thật', () => {
    const copy = [...rows];
    sortReportRows(rows, col('t'), 'asc');
    expect(rows).toEqual(copy);
    expect(sortReportRows(rows, col('t'), 'asc').map((row) => row['name'])[0]).toBe('Ân Nguyễn');
  });
});
