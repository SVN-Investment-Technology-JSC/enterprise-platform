import { compareSortValues, formatMyLeaveDays, myCompOffKindLabel, myCompOffLotStatus, myCompOffNote, myLeaveYearOptions, sortRows } from './my-leave-model';

describe('Phép của tôi: mô hình hiển thị', () => {
  it('chọn năm: năm sau, năm nay và 5 năm trước, mới nhất trước', () => {
    const options = myLeaveYearOptions(2026);
    expect(options).toHaveLength(7);
    expect(options[0]).toEqual({ value: '2027', label: 'Năm 2027' });
    expect(options[1]).toEqual({ value: '2026', label: 'Năm 2026' });
    expect(options.at(-1)).toEqual({ value: '2021', label: 'Năm 2021' });
  });

  it('sắp xếp: số theo giá trị, chữ theo tiếng Việt, ô trống luôn xuống cuối ở cả hai chiều, ổn định', () => {
    expect(sortRows([3, 10, 2], (n) => n, 'asc')).toEqual([2, 3, 10]);
    expect(sortRows([3, 10, 2], (n) => n, 'desc')).toEqual([10, 3, 2]);
    expect(sortRows(['Đào', 'Anh', 'Ân', 'Bình'], (s) => s, 'asc')).toEqual(['Anh', 'Ân', 'Bình', 'Đào']);
    const rows = [{ id: 'a', v: null }, { id: 'b', v: '2026-02-01' }, { id: 'c', v: '2026-01-01' }, { id: 'd', v: null }];
    expect(sortRows(rows, (r) => r.v, 'asc').map((r) => r.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(sortRows(rows, (r) => r.v, 'desc').map((r) => r.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(sortRows(rows, undefined, 'asc')).toEqual(rows);
    expect(compareSortValues(1, 1, 'asc')).toBe(0);
  });

  it('số ngày kiểu Việt Nam: dấu phẩy, bỏ số 0 thừa, dấu + khi tăng', () => {
    expect(formatMyLeaveDays(1.5)).toBe('1,5');
    expect(formatMyLeaveDays(12)).toBe('12');
    expect(formatMyLeaveDays(0.25, true)).toBe('+0,25');
    expect(formatMyLeaveDays(-0.5, true)).toBe('-0,5');
    expect(formatMyLeaveDays(null)).toBe('—');
  });

  it('tên giao dịch quỹ nghỉ bù và ghi chú nói theo người dùng cuối', () => {
    expect(myCompOffKindLabel({ kind: 'ACCRUAL', days: 1, source: null })).toBe('Cộng quỹ');
    expect(myCompOffKindLabel({ kind: 'ADJUST', days: -0.5, source: 'MANUAL' })).toBe('Điều chỉnh giảm');
    expect(myCompOffKindLabel({ kind: 'ADJUST', days: 2, source: 'MANUAL' })).toBe('Điều chỉnh tăng');
    expect(myCompOffKindLabel({ kind: 'ADJUST', days: 2, source: 'IMPORT' })).toBe('Điều chỉnh (nhập từ Excel)');
    expect(myCompOffKindLabel({ kind: 'EXPIRE', days: -1, source: null })).toBe('Hết hạn');
    expect(myCompOffNote({ kind: 'ACCRUAL', reason: null, periodMonth: '2026-10', sourceHours: 63, excessHours: 23 })).toBe(
      'Giờ làm thêm vượt trần của tháng 10/2026 · 23 giờ dư',
    );
    expect(myCompOffNote({ kind: 'ADJUST', reason: 'Bù trực lễ', periodMonth: null, sourceHours: null, excessHours: null })).toBe('Bù trực lễ');
  });

  it('tình trạng lô theo hạn dùng', () => {
    expect(myCompOffLotStatus({ expiresOn: null, expired: false }, '2026-12-01')).toBe('Không thời hạn');
    expect(myCompOffLotStatus({ expiresOn: '2026-12-10', expired: false }, '2026-12-01')).toBe('Sắp hết hạn (còn 9 ngày)');
    expect(myCompOffLotStatus({ expiresOn: '2027-06-30', expired: false }, '2026-12-01')).toBe('Còn hạn');
    expect(myCompOffLotStatus({ expiresOn: '2026-11-30', expired: true }, '2026-12-01')).toBe('Quá hạn, chờ thu hồi');
  });
});
