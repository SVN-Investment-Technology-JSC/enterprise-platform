import {
  initialRevisionForm,
  localDateTimeOf,
  notRevisableNote,
  revisionKindOf,
  revisionPayload,
} from './request-revision-model';

describe('sửa đơn / gửi lại đơn bị trả lại: hàm thuần', () => {
  it('nhận cả khoá màn duyệt lẫn khoá API; tạm ứng, đính chính hồ sơ, đơn tuỳ chỉnh không sửa được', () => {
    expect(revisionKindOf('ATTENDANCE')).toBe('correction');
    expect(revisionKindOf('OT')).toBe('ot');
    expect(revisionKindOf('business_trip')).toBe('business_trip');
    expect(revisionKindOf('LEAVE')).toBe('leave');
    expect(revisionKindOf('SHIFT_CHANGE')).toBe('shift_change');
    for (const kind of ['ADVANCE', 'PROFILE', 'CUSTOM', 'custom', undefined]) expect(revisionKindOf(kind)).toBeNull();
    expect(notRevisableNote('ADVANCE')).toContain('tạm ứng');
    expect(notRevisableNote('CUSTOM')).toContain('từ chối đơn');
  });

  it('đơn OT cũ chỉ có ngày và giờ: dựng từ / đến, qua nửa đêm sang ngày hôm sau', () => {
    const form = initialRevisionForm('ot', { workDate: '2027-01-04', startTime: '22:00:00', endTime: '02:00:00', reasonId: 'r1' });
    expect(form).toMatchObject({ fromAt: '2027-01-04T22:00', toAt: '2027-01-05T02:00', reasonId: 'r1' });
  });

  it('chỉ gửi trường đã đổi; không đổi gì thì rỗng', () => {
    const raw = { fromAt: '2027-01-04T18:00', toAt: '2027-01-04T19:00', reasonId: 'r1', description: 'Triển khai', destination: 'Hà Nội' };
    const initial = initialRevisionForm('business_trip', raw);
    expect(revisionPayload('business_trip', initial, initial)).toEqual({});
    expect(
      revisionPayload('business_trip', initial, { ...initial, toAt: '2027-01-05T17:00', destination: ' Đà Nẵng ', description: 'Triển khai ' }),
    ).toEqual({ fromAt: '2027-01-04T18:00', toAt: '2027-01-05T17:00', destination: 'Đà Nẵng' });
    expect(() => revisionPayload('business_trip', initial, { ...initial, toAt: '2027-01-04T17:00' })).toThrow('phải sau');
    expect(() => revisionPayload('business_trip', initial, { ...initial, destination: '  ' })).toThrow('nơi công tác');
  });

  it('giải trình công: đơn cũ thiếu giờ thì nhập một mốc; gửi mốc theo ISO, giữ ngày công của đơn', () => {
    const initial = initialRevisionForm('correction', { requestDate: '2026-09-01', newCheckInAt: null, newCheckOutAt: null });
    expect(initial).toMatchObject({ punchDate: '2026-09-01', punchTime: '' });
    expect(() => revisionPayload('correction', initial, { ...initial, punchKind: 'IN', punchTime: '8:5' })).toThrow('HH:mm');
    const payload = revisionPayload('correction', initial, { ...initial, punchKind: 'IN', punchTime: '08:05' });
    expect(payload.punches).toEqual([{ kind: 'IN', at: new Date('2026-09-01T08:05').toISOString() }]);
    const withPunch = initialRevisionForm('correction', {
      requestDate: '2026-09-01',
      correctedPunches: [{ kind: 'OUT', at: new Date('2026-09-01T17:00').toISOString() }],
    });
    expect(withPunch).toMatchObject({ punchKind: 'OUT', punchTime: '17:00' });
  });

  it('nghỉ phép: đổi loại nghỉ gửi leaveTypeId, không gửi lý do danh mục', () => {
    const initial = initialRevisionForm('leave', { leaveTypeId: 'l1', fromDate: '2027-01-04', toDate: '2027-01-04' });
    expect(initial).toMatchObject({ fromAt: '2027-01-04T08:00', toAt: '2027-01-04T17:00' });
    expect(revisionPayload('leave', initial, { ...initial, leaveTypeId: 'l2', reasonId: 'x' })).toEqual({ leaveTypeId: 'l2' });
  });

  it('chuỗi ngày giờ địa phương giữ nguyên; giá trị sai thành rỗng', () => {
    expect(localDateTimeOf('2027-01-04T18:00')).toBe('2027-01-04T18:00');
    expect(localDateTimeOf('abc')).toBe('');
    expect(localDateTimeOf(null)).toBe('');
  });
});
