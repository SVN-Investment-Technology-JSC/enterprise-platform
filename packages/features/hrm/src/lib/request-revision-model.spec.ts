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

  it('đơn OT một khoảng: Ngày hôm sau lấy từ đơn (chưa khai báo là làm việc bình thường), đổi thì chỉ gửi nextDayRest', () => {
    const raw = { fromAt: '2027-01-04T22:00', toAt: '2027-01-05T04:00', reasonId: 'r1' };
    const initial = initialRevisionForm('ot', raw);
    expect(initial).toMatchObject({ nextDayRest: 'NONE', ranges: [] });
    expect(initialRevisionForm('ot', { ...raw, nextDayRest: 'HALF' }).nextDayRest).toBe('HALF');
    expect(revisionPayload('ot', initial, initial)).toEqual({});
    expect(revisionPayload('ot', initial, { ...initial, nextDayRest: 'FULL' })).toEqual({ nextDayRest: 'FULL' });
    // Loại đơn khác không có Ngày hôm sau.
    expect(initialRevisionForm('leave', { ...raw, nextDayRest: 'FULL' }).nextDayRest).toBe('NONE');
  });

  it('đơn OT nhiều khoảng: dựng từng khoảng, gửi theo id và chỉ khoảng đã đổi', () => {
    const range = (id: string, day: string, nextDayRest?: string) => ({
      id,
      workDate: day,
      startTime: '17:30:00',
      endTime: '20:30:00',
      fromAt: null,
      toAt: null,
      ...(nextDayRest ? { nextDayRest } : {}),
    });
    const raw = {
      fromAt: '2026-12-10T17:30',
      toAt: '2026-12-10T20:30',
      groupRanges: [range('a', '2026-12-10', 'NONE'), range('b', '2026-12-11', 'FULL'), range('c', '2026-12-12')],
    };
    const initial = initialRevisionForm('ot', raw);
    // Đơn cũ không có mốc tuyệt đối: dựng từ ngày làm và giờ; chưa khai báo là làm việc bình thường.
    expect(initial.ranges).toEqual([
      { id: 'a', fromAt: '2026-12-10T17:30', toAt: '2026-12-10T20:30', nextDayRest: 'NONE' },
      { id: 'b', fromAt: '2026-12-11T17:30', toAt: '2026-12-11T20:30', nextDayRest: 'FULL' },
      { id: 'c', fromAt: '2026-12-12T17:30', toAt: '2026-12-12T20:30', nextDayRest: 'NONE' },
    ]);
    expect(revisionPayload('ot', initial, initial)).toEqual({});
    const form = {
      ...initial,
      // Thời gian cấp đơn không được gửi với đơn nhiều khoảng, dù có bị đổi.
      fromAt: '2026-12-10T18:00',
      ranges: initial.ranges.map((r) =>
        r.id === 'b' ? { ...r, toAt: '2026-12-11T21:00' } : r.id === 'c' ? { ...r, nextDayRest: 'HALF' as const } : r,
      ),
    };
    expect(revisionPayload('ot', initial, form)).toEqual({
      ranges: [
        { id: 'b', fromAt: '2026-12-11T17:30', toAt: '2026-12-11T21:00' },
        { id: 'c', nextDayRest: 'HALF' },
      ],
    });
    expect(() =>
      revisionPayload('ot', initial, { ...initial, ranges: initial.ranges.map((r) => (r.id === 'b' ? { ...r, toAt: '2026-12-11T17:00' } : r)) }),
    ).toThrow('Khoảng 2: đến ngày giờ phải sau');
    // Lý do và mô tả dùng chung cho cả nhóm vẫn gửi ở cấp đơn.
    expect(revisionPayload('ot', initial, { ...initial, description: 'mới' })).toEqual({ description: 'mới' });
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
