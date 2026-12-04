import { approvalDetail } from './hrm-approval-detail.js';

describe('approvalDetail', () => {
  const ot = { work_date: '2026-03-12', start_time: '18:00:00', end_time: '21:00:00', planned_minutes: 180 };

  it('đơn làm thêm giờ: ngày, khoảng giờ và thời lượng', () => {
    expect(approvalDetail('ot', ot)).toBe('thứ Năm 12/03, 18:00–21:00 (3 giờ)');
    // pg trả cột date thành Date theo giờ máy.
    expect(approvalDetail('ot', { ...ot, work_date: new Date(2026, 2, 15), planned_minutes: 90 })).toBe(
      'Chủ nhật 15/03, 18:00–21:00 (1 giờ 30 phút)',
    );
  });

  it('đơn nghỉ: chỉ ngày và số ngày, không có loại nghỉ hay lý do', () => {
    const leave = {
      from_date: '2026-03-12',
      to_date: '2026-03-13',
      duration: '1.50',
      reason: 'Khám bệnh',
      leave_type_name: 'Nghỉ ốm',
    };
    expect(approvalDetail('leave', leave, 'DAYS')).toBe('thứ Năm 12/03 – thứ Sáu 13/03 (1,5 ngày)');
    expect(approvalDetail('leave', { ...leave, to_date: '2026-03-12', duration: '0.50' }, 'DAYS')).toBe(
      'thứ Năm 12/03 (0,5 ngày)',
    );
  });

  it('loại nghỉ tính theo giờ hoặc chưa biết đơn vị thì chỉ ghi ngày', () => {
    const leave = { from_date: '2026-03-12', to_date: '2026-03-12', duration: '4.00' };
    expect(approvalDetail('leave', leave, 'HOURS')).toBe('thứ Năm 12/03');
    expect(approvalDetail('leave', leave)).toBe('thứ Năm 12/03');
  });

  it('công tác và chỉnh sửa chấm công ghi ngày', () => {
    expect(
      approvalDetail('business_trip', { from_date: '2026-03-16', to_date: '2026-03-18', days_count: '3.00' }),
    ).toBe('thứ Hai 16/03 – thứ Tư 18/03 (3 ngày)');
    expect(approvalDetail('correction', { request_date: '2026-03-14' })).toBe('thứ Bảy 14/03');
  });

  it('thiếu dữ liệu, đơn nhiều khoảng và loại đơn khác: không có chi tiết', () => {
    expect(approvalDetail('ot', {})).toBeUndefined();
    expect(approvalDetail('ot', { ...ot, group_id: 'o1' })).toBeUndefined();
    expect(approvalDetail('advance', { requested_amount: 5_000_000, from_date: '2026-03-12' })).toBeUndefined();
  });
});
