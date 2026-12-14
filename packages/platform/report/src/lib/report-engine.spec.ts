import { resolveReportPeriod } from '@enterprise-platform/contracts-report';
import { buildReportQuery, describeReportSource, ReportQueryError, type ReportSourceDefinition } from './report-engine';

const source: ReportSourceDefinition = {
  key: 'test.trips',
  module: 'hrm',
  category: 'requests',
  label: 'Đơn công tác',
  description: '',
  from: 'FROM trips t',
  period: { label: 'Thời gian', fromSql: 't.from_date', toSql: 't.to_date' },
  unitSql: 't.unit_id',
  personSql: 't.employee_id',
  fields: [
    { key: 'name', label: 'Nhân viên', type: 'text', sql: 't.name' },
    { key: 'days', label: 'Số ngày', type: 'number', sql: 't.days' },
    { key: 'from_date', label: 'Từ ngày', type: 'date', sql: 't.from_date' },
    { key: 'status', label: 'Trạng thái', type: 'enum', sql: 't.status' },
    { key: 'fee', label: 'Phụ phí', type: 'money', sql: 't.fee', requires: ['hrm.request.finance'] },
  ],
};
const ctx = { permissions: [] as string[], scope: (p: (v: unknown) => string) => `t.tenant = ${p('T1')}`, scopeLabel: 'Toàn công ty' };

describe('bộ máy truy vấn báo cáo', () => {
  it('danh sách: chỉ trường khai báo, giá trị đi dạng tham số, phạm vi luôn đứng đầu', () => {
    const built = buildReportQuery(
      source,
      { columns: ['name', 'from_date'], filters: [{ field: 'name', op: 'contains', value: "a'; DROP TABLE x; --" }] },
      ctx,
    );
    expect(built.text).toContain('FROM trips t WHERE (t.tenant = $1)');
    expect(built.text).toContain(`to_char((t.from_date)::date, 'YYYY-MM-DD')`);
    expect(built.text).not.toContain('DROP TABLE');
    expect(built.values).toEqual(['T1', "a'; DROP TABLE x; --"]);
    expect(built.columns.map((c) => c.key)).toEqual(['name', 'from_date']);
  });

  it('tổng hợp: nhóm theo, đếm, cộng; sắp xếp theo chỉ số', () => {
    const built = buildReportQuery(
      source,
      { groupBy: ['name'], measures: [{ agg: 'count' }, { agg: 'sum', field: 'days' }], sort: [{ key: 'm1', dir: 'desc' }] },
      ctx,
    );
    expect(built.text).toMatch(/SELECT \(t\.name\) AS "g0", count\(\*\) AS "m0", sum\(\(t\.days\)::numeric\) AS "m1"/);
    expect(built.text).toContain('GROUP BY 1');
    expect(built.text).toContain('ORDER BY 3 DESC NULLS LAST');
    expect(built.columns.map((c) => c.label)).toEqual(['Nhân viên', 'Số dòng', 'Tổng số ngày']);
  });

  it('kỳ, đơn vị, nhân viên của trang: dữ liệu giao với kỳ', () => {
    const built = buildReportQuery(
      source,
      { columns: ['name'], period: { from: '2026-12-01', to: '2026-12-31' }, unitIds: ['u1'], personIds: ['e1'] },
      ctx,
    );
    expect(built.text).toContain('(t.from_date)::date <= $2::date');
    expect(built.text).toContain('COALESCE((t.to_date)::date, (t.from_date)::date) >= $3::date');
    expect(built.text).toContain('(t.unit_id)::text = ANY($4::text[])');
    expect(built.values.slice(1)).toEqual(['2026-12-31', '2026-12-01', ['u1'], ['e1']]);
  });

  it('trường không có quyền: bị khoá trong danh mục, không xem, lọc, cộng được', () => {
    const described = describeReportSource(source, []);
    expect(described.fields.find((f) => f.key === 'fee')).toMatchObject({ locked: true });
    expect(described.pageFilters).toEqual({ period: 'Thời gian', unit: true, person: 'employee' });
    expect(() => buildReportQuery(source, { columns: ['fee'] }, ctx)).toThrow(ReportQueryError);
    expect(() => buildReportQuery(source, { measures: [{ agg: 'sum', field: 'fee' }] }, ctx)).toThrow(/không có quyền/);
    expect(() => buildReportQuery(source, { columns: ['name'], filters: [{ field: 'fee', op: 'gte', value: 1 }] }, ctx)).toThrow(ReportQueryError);
    // Danh sách mặc định (không chọn cột) bỏ trường bị khoá.
    expect(buildReportQuery(source, {}, ctx).columns.map((c) => c.key)).not.toContain('fee');
    // Có quyền thì dùng được.
    expect(buildReportQuery(source, { columns: ['fee'] }, { ...ctx, permissions: ['hrm.request.finance'] }).columns[0].type).toBe('money');
  });

  it('từ chối trường lạ, phép tính sai kiểu, quá nhiều nhóm, ngày sai dạng', () => {
    expect(() => buildReportQuery(source, { columns: ['password'] }, ctx)).toThrow(/không có trong nguồn/);
    expect(() => buildReportQuery(source, { measures: [{ agg: 'sum', field: 'name' }] }, ctx)).toThrow(/không phải số/);
    expect(() => buildReportQuery(source, { groupBy: ['name', 'days', 'status', 'from_date'], measures: [{ agg: 'count' }] }, ctx)).toThrow(/3 trường/);
    expect(() => buildReportQuery(source, { columns: ['name'], period: { from: '1/12/2026' } }, ctx)).toThrow(/Kỳ/);
    expect(() => buildReportQuery(source, { columns: ['name'], filters: [{ field: 'from_date', op: 'gte', value: 'hôm qua' }] }, ctx)).toThrow(
      /YYYY-MM-DD/,
    );
  });

  it('giới hạn dòng: tối đa 5.000, lấy thêm một dòng để biết đã cắt', () => {
    expect(buildReportQuery(source, { columns: ['name'], limit: 99999 }, ctx).text).toMatch(/LIMIT 5001$/);
    expect(buildReportQuery(source, { columns: ['name'] }, ctx).text).toMatch(/LIMIT 1001$/);
  });
});

describe('kỳ báo cáo', () => {
  it('đổi kỳ chọn nhanh thành ngày cụ thể', () => {
    expect(resolveReportPeriod('today', '2026-12-14')).toEqual({ from: '2026-12-14', to: '2026-12-14' });
    expect(resolveReportPeriod('this_week', '2026-12-14')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(resolveReportPeriod('this_week', '2026-12-13')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(resolveReportPeriod('this_month', '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(resolveReportPeriod('last_month', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(resolveReportPeriod('this_quarter', '2026-11-10')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(resolveReportPeriod('none', '2026-12-14')).toEqual({});
    expect(resolveReportPeriod('custom', '2026-12-14', { from: '2026-01-01' })).toEqual({ from: '2026-01-01', to: undefined });
  });
});
