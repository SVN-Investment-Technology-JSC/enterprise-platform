import {
  assertDateRange,
  displayStatusOf,
  endEarlyDate,
  parseProjects,
  parseSecondmentInput,
  rangesOverlap,
  sameProjects,
  SecondmentRuleError,
  statusFromProcedure,
} from './secondment';

const EMP = '11111111-1111-4111-8111-111111111111';
const MGR = '22222222-2222-4222-8222-222222222222';

describe('quy tắc lệnh điều động', () => {
  it('khoảng ngày: đến ngày không trước từ ngày, định dạng YYYY-MM-DD', () => {
    expect(assertDateRange('2026-12-05', '2026-12-05')).toEqual({ fromDate: '2026-12-05', toDate: '2026-12-05' });
    expect(() => assertDateRange('2026-12-06', '2026-12-05')).toThrow(SecondmentRuleError);
    expect(() => assertDateRange('05/12/2026', '2026-12-05')).toThrow('"Từ ngày" không hợp lệ.');
  });

  it('chuẩn hoá lệnh mới; thiếu nơi đến / QLTT báo lỗi tiếng Việt; mặc định gửi duyệt', () => {
    const input = parseSecondmentInput({
      employeeId: EMP,
      destination: '  Dự án A ',
      fromDate: '2026-12-05',
      toDate: '2026-12-20',
      actingManagerUserId: MGR.toUpperCase(),
    });
    expect(input).toMatchObject({ destination: 'Dự án A', actingManagerUserId: MGR, submit: true, projectId: null });
    expect(() => parseSecondmentInput({ employeeId: EMP, fromDate: '2026-12-05', toDate: '2026-12-20', actingManagerUserId: MGR })).toThrow(
      'Nhập nơi điều động đến',
    );
    expect(() => parseSecondmentInput({ employeeId: EMP, destination: 'X', fromDate: '2026-12-05', toDate: '2026-12-20' })).toThrow(
      'Chọn người quản lý trực tiếp tạm thời.',
    );
  });

  it('dự án liên quan: nhiều dự án, bỏ trùng id (giữ lần đầu), id hoa thường như nhau, nhãn cắt 300, cặp cũ projectId/projectLabel vẫn nhận', () => {
    const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    expect(parseProjects([{ id: A, label: ' DA1 - Một ' }, { id: B.toUpperCase(), label: 'DA2' }, { id: A, label: 'trùng' }])).toEqual([
      { id: A, label: 'DA1 - Một' },
      { id: B, label: 'DA2' },
    ]);
    expect(parseProjects([{ id: A, label: 'x'.repeat(400) }])[0].label).toHaveLength(300);
    expect(parseProjects(undefined)).toEqual([]);
    expect(parseProjects(undefined, A, 'DA1')).toEqual([{ id: A, label: 'DA1' }]);
    expect(parseProjects([])).toEqual([]);
    expect(() => parseProjects([{ id: 'không-phải-uuid', label: 'x' }])).toThrow('Dự án liên quan không hợp lệ.');
    expect(() => parseProjects('A')).toThrow('Danh sách dự án liên quan không hợp lệ.');
    const many = Array.from({ length: 21 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, label: `DA${i}` }));
    expect(() => parseProjects(many)).toThrow('tối đa 20 dự án');
    expect(parseProjects(many.slice(0, 20))).toHaveLength(20);
    expect(sameProjects([{ id: A, label: 'x' }], [{ id: A, label: 'x' }])).toBe(true);
    expect(sameProjects([{ id: A, label: 'x' }], [{ id: A, label: 'y' }])).toBe(false);
    const input = parseSecondmentInput({
      employeeId: EMP, destination: 'X', fromDate: '2026-12-05', toDate: '2026-12-20', actingManagerUserId: MGR,
      projects: [{ id: A, label: 'DA1' }, { id: B, label: 'DA2' }],
    });
    expect(input).toMatchObject({ projectId: A, projectLabel: 'DA1' });
    expect(input.projects).toHaveLength(2);
  });

  it('chồng ngày tính cả hai đầu', () => {
    expect(rangesOverlap({ fromDate: '2026-12-01', toDate: '2026-12-10' }, { fromDate: '2026-12-10', toDate: '2026-12-20' })).toBe(true);
    expect(rangesOverlap({ fromDate: '2026-12-01', toDate: '2026-12-09' }, { fromDate: '2026-12-10', toDate: '2026-12-20' })).toBe(false);
  });

  it('hết hạn là trạng thái hiển thị của lệnh có hiệu lực đã qua "đến ngày"', () => {
    expect(displayStatusOf('EFFECTIVE', '2026-12-01', '2026-12-02')).toBe('EXPIRED');
    expect(displayStatusOf('EFFECTIVE', '2026-12-02', '2026-12-02')).toBe('EFFECTIVE');
    expect(displayStatusOf('PENDING', '2026-12-01', '2026-12-02')).toBe('PENDING');
  });

  it('kết thúc sớm: chỉ lệnh có hiệu lực, ngày trong [từ ngày, đến ngày)', () => {
    const order = { status: 'EFFECTIVE' as const, fromDate: '2026-12-05', toDate: '2026-12-20' };
    expect(endEarlyDate(order, '2026-12-10')).toBe('2026-12-10');
    expect(() => endEarlyDate(order, '2026-12-04')).toThrow('hãy huỷ lệnh');
    expect(() => endEarlyDate(order, '2026-12-20')).toThrow(SecondmentRuleError);
    expect(() => endEarlyDate({ ...order, status: 'PENDING' }, '2026-12-10')).toThrow('đang có hiệu lực');
  });

  it('trạng thái theo hồ sơ Quy trình', () => {
    expect(statusFromProcedure('PENDING', 'completed')).toBe('EFFECTIVE');
    expect(statusFromProcedure('PENDING', 'rejected')).toBe('REJECTED');
    expect(statusFromProcedure('PENDING', 'cancelled')).toBe('CANCELLED');
    expect(statusFromProcedure('EFFECTIVE', 'running')).toBe('PENDING');
    expect(statusFromProcedure('EFFECTIVE', 'reversed')).toBe('DRAFT');
    expect(statusFromProcedure('PENDING', 'running')).toBeNull();
    expect(statusFromProcedure('CANCELLED', 'completed')).toBeNull();
  });
});
