import {
  detailFields,
  detailFieldsOf,
  leaveQuantityLabel,
} from './approvals-model';

describe('nhãn thông tin bổ sung theo loại đơn', () => {
  it('đơn làm thêm giờ không dùng nhãn của nghỉ phép', () => {
    const labels = detailFieldsOf('OT');
    for (const key of [
      'duration',
      'groupCount',
      'startTime',
      'endTime',
      'plannedMinutes',
    ])
      expect(labels).not.toHaveProperty(key);
    expect(Object.values(labels)).not.toContain('Số lượng nghỉ');
    expect(Object.values(labels)).not.toContain('Số khoản nghỉ');
  });

  it('các loại đơn khác giữ nguyên', () => {
    expect(detailFieldsOf('LEAVE')).toBe(detailFields);
    expect(detailFieldsOf('LEAVE').duration).toBe('Số lượng nghỉ');
    expect(detailFieldsOf('BUSINESS_TRIP').destination).toBe(
      'Địa điểm công tác',
    );
  });
});

describe('leaveQuantityLabel: số lượng nghỉ kèm đơn vị', () => {
  it('theo đơn vị của loại nghỉ', () => {
    expect(leaveQuantityLabel(2.5, 'DAYS')).toBe('2,5 ngày');
    expect(leaveQuantityLabel(12, 'DAYS')).toBe('12 ngày');
    expect(leaveQuantityLabel(8, 'HOURS')).toBe('8 giờ');
    expect(leaveQuantityLabel(1.75, 'HOURS')).toBe('1,75 giờ');
  });

  it('chưa biết đơn vị (API cũ) thì chỉ có số', () => {
    expect(leaveQuantityLabel(3, undefined)).toBe('3');
  });
});
