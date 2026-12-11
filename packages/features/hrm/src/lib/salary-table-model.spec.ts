import type { HrmSalaryColumnDef, HrmSalaryTableRow } from '@enterprise-platform/contracts-hrm';
import {
  DEFAULT_SALARY_FILTERS,
  allowanceUnit,
  allowanceValue,
  buildGridColumns,
  filterSalaryRows,
  groupSpans,
  readHiddenColumns,
  salaryExportRows,
  salaryTotals,
  sortSalaryRows,
} from './salary-table-model';

const col = (o: Partial<HrmSalaryColumnDef> & { key: string; title: string }): HrmSalaryColumnDef => ({
  group: 'G', scope: 'EMPLOYEE', kind: 'SYSTEM', source: null, payItemId: null, formula: null, ...o,
});
const config: HrmSalaryColumnDef[] = [
  col({ key: 'LUONG', title: 'Lương cơ bản', group: 'Lương', source: 'BASE_SALARY' }),
  col({ key: 'PC', title: 'Điện thoại', group: 'Phụ cấp', kind: 'INPUT', payItemId: 'pi' }),
  col({ key: 'TONG', title: 'Tổng', group: 'Tổng', kind: 'FORMULA', formula: 'LUONG + PC' }),
  col({ key: 'THUONG', title: 'Thưởng tháng', scope: 'MONTH', kind: 'INPUT' }),
];
const row = (o: Partial<HrmSalaryTableRow>): HrmSalaryTableRow => ({
  employeeId: 'e1', employeeCode: 'NV1', fullName: 'An', departmentId: 'd1', departmentName: 'KT', positionName: 'Kế toán', employmentStatus: 'OFFICIAL',
  current: { profileId: 'p', baseSalary: 10_000_000, salaryType: 'GROSS', currency: 'VND', effectiveFrom: '2026-01-01', effectiveTo: null }, upcoming: null,
  allowances: [{ payItemId: 'pi', method: 'FIXED_MONTHLY', monthlyAmount: 500_000, rate: null, percent: null, own: true }],
  fixedAllowanceTotal: 500_000, insuranceBase: null, dependentCount: 0, lastChangedAt: null, ownLocked: false,
  values: { LUONG: 10_000_000, PC: 500_000, TONG: 10_500_000 }, ...o,
});

describe('buildGridColumns', () => {
  it('cột cố định + cột theo mẫu; cột theo tháng chưa hiện; không có cột mã; chỉ cột lương cơ bản và Nhân viên dính trái', () => {
    const cols = buildGridColumns(config);
    expect(cols.map((c) => c.label)).toEqual(['Nhân viên', 'Phòng ban', 'Chức danh', 'Loại lương', 'Lương cơ bản', 'Điện thoại', 'Tổng', 'Hiệu lực từ', 'Thay đổi sắp tới', 'Cập nhật gần nhất']);
    expect(cols.filter((c) => c.sticky).map((c) => c.id)).toEqual(['name', 'col:LUONG']);
    expect(cols.find((c) => c.id === 'col:PC')?.edit).toEqual({ kind: 'allowance', payItemId: 'pi' });
    expect(cols.find((c) => c.id === 'col:LUONG')?.edit).toEqual({ kind: 'base' });
    expect(cols.find((c) => c.id === 'col:TONG')).toMatchObject({ formula: true });
    expect(cols.find((c) => c.id === 'col:TONG')?.edit).toBeUndefined();
  });
  it('nhóm gộp: cột liền nhau cùng nhóm thành một ô', () => {
    expect(groupSpans(buildGridColumns(config).slice(0, 5))).toEqual([{ group: 'Nhân viên', span: 3 }, { group: 'Lương', span: 2 }]);
  });
  it('số hiển thị của ô phụ cấp: số hàng tháng, hoặc đơn giá kèm hậu tố', () => {
    expect(allowanceValue({ payItemId: 'x', method: 'PER_WORKDAY', monthlyAmount: null, rate: 30_000, percent: null, own: false })).toBe(30_000);
    expect(allowanceUnit({ payItemId: 'x', method: 'PER_WORKDAY', monthlyAmount: null, rate: 30_000, percent: null, own: false })).toBe('/công');
    expect(allowanceUnit({ payItemId: 'x', method: 'FIXED_MONTHLY', monthlyAmount: 1, rate: null, percent: null, own: false })).toBe('');
    expect(allowanceValue(undefined)).toBeNull();
  });
});

describe('lọc, sắp xếp, tổng, xuất', () => {
  const rows = [
    row({}),
    row({ employeeId: 'e2', employeeCode: 'NV2', fullName: 'Đặng Bình', departmentId: 'd2', employmentStatus: 'RESIGNED', current: { profileId: 'q', baseSalary: 8_000_000, salaryType: 'NET', currency: 'VND', effectiveFrom: '2026-01-01', effectiveTo: null }, allowances: [], values: { LUONG: 8_000_000, PC: null, TONG: 8_000_000 } }),
    row({ employeeId: 'e3', fullName: 'Chi', employeeCode: 'NV3', current: null, allowances: [], values: { LUONG: null, PC: null, TONG: 0 } }),
  ];
  const cols = buildGridColumns(config);
  it('mặc định chỉ người đang làm việc; lọc trạng thái, loại lương, phòng ban; tìm không dấu theo tên hoặc mã', () => {
    expect(filterSalaryRows(rows, DEFAULT_SALARY_FILTERS).map((r) => r.employeeId)).toEqual(['e1', 'e3']);
    expect(filterSalaryRows(rows, { ...DEFAULT_SALARY_FILTERS, status: 'ALL' })).toHaveLength(3);
    expect(filterSalaryRows(rows, { ...DEFAULT_SALARY_FILTERS, status: 'ALL', salaryType: 'NET' }).map((r) => r.employeeId)).toEqual(['e2']);
    expect(filterSalaryRows(rows, { ...DEFAULT_SALARY_FILTERS, status: 'ALL', salaryType: 'NONE' }).map((r) => r.employeeId)).toEqual(['e3']);
    expect(filterSalaryRows(rows, { ...DEFAULT_SALARY_FILTERS, status: 'ALL', unitId: 'd2' })).toHaveLength(1);
    expect(filterSalaryRows(rows, { ...DEFAULT_SALARY_FILTERS, status: 'ALL', search: 'dang binh' })).toHaveLength(1);
    expect(filterSalaryRows(rows, { ...DEFAULT_SALARY_FILTERS, status: 'ALL', search: 'nv3' })).toHaveLength(1);
  });
  it('sắp xếp số tăng/giảm, ô trống luôn cuối', () => {
    const asc = sortSalaryRows(rows, cols, { id: 'col:LUONG', direction: 'asc' }).map((r) => r.employeeId);
    const desc = sortSalaryRows(rows, cols, { id: 'col:LUONG', direction: 'desc' }).map((r) => r.employeeId);
    expect(asc).toEqual(['e2', 'e1', 'e3']);
    expect(desc).toEqual(['e1', 'e2', 'e3']);
    expect(sortSalaryRows(rows, cols, null).map((r) => r.employeeId)).toEqual(['e1', 'e2', 'e3']);
  });
  it('tổng theo cột tiền của dữ liệu đang lọc; xuất Excel đúng cột kèm dòng tổng', () => {
    const shown = filterSalaryRows(rows, DEFAULT_SALARY_FILTERS);
    const totals = salaryTotals(shown, cols);
    expect(totals['col:LUONG']).toBe(10_000_000);
    expect(totals['col:PC']).toBe(500_000);
    expect(totals['col:TONG']).toBe(10_500_000);
    const visible = cols.filter((c) => ['name', 'col:LUONG', 'col:PC'].includes(c.id));
    const out = salaryExportRows(shown, visible);
    expect(out[0]).toEqual(['Nhân viên', 'Lương cơ bản', 'Điện thoại']);
    expect(out[1]).toEqual(['An (NV1)', 10_000_000, 500_000]);
    expect(out[2]).toEqual(['Chi (NV3)', '', '']);
    expect(out.at(-1)).toEqual(['Tổng (2 nhân viên)', 10_000_000, 500_000]);
  });
  it('đọc cột ẩn từ localStorage: sai định dạng hoặc lỗi thì coi như không ẩn gì', () => {
    expect(readHiddenColumns({ getItem: () => '["col:PC"]' })).toEqual(['col:PC']);
    expect(readHiddenColumns({ getItem: () => 'rác' })).toEqual([]);
    expect(readHiddenColumns({ getItem: () => { throw new Error('x'); } })).toEqual([]);
    expect(readHiddenColumns(null)).toEqual([]);
  });
});
