import {
  absenceEndDate,
  absenceExtrasProblem,
  absenceGroupSummary,
  absencePayload,
  nextAbsenceWindow,
  absencePresetFromQuery,
  correctionPresetFromQuery,
  correctionPresetHref,
  absenceShiftMinutes,
  absenceSuggestionHref,
  absenceSuggestionLabel,
  absenceTreatment,
  absenceTreatmentLabel,
  absenceWindowProblem,
} from './absence-model';

const shift = { start: '07:30', end: '11:30' };

describe('đơn vắng mặt: mô hình giao diện', () => {
  it('hai cách tính của lý do: có lương / không lương', () => {
    expect(absenceTreatment({ paid: true, countsAsWork: true })).toBe('PAID');
    expect(absenceTreatment({ paid: true })).toBe('PAID');
    expect(absenceTreatment({ paid: false, countsAsWork: false })).toBe('UNPAID');
    expect(absenceTreatmentLabel({ paid: true })).toBe('Có lương');
    expect(absenceTreatmentLabel({ paid: false })).toBe('Không lương');
  });

  it('báo sớm khoảng vắng sai: giờ ngược, ngoài ca, nằm trong giờ nghỉ', () => {
    expect(absenceWindowProblem('2026-11-03', '07:30', '08:30', shift)).toBeNull();
    expect(absenceWindowProblem('2026-11-03', '08:30', '07:30', shift)).toMatch(/sau giờ bắt đầu/);
    expect(absenceWindowProblem('2026-11-03', '06:00', '08:00', shift)).toMatch(/trong ca/);
    expect(absenceWindowProblem('2026-11-03', '10:30', '12:30', shift)).toMatch(/trong ca/);
    expect(absenceWindowProblem('', '07:30', '08:30', shift)).toMatch(/Chọn ngày/);
    const lunch = { start: '08:00', end: '17:00', breakStart: '12:00', breakEnd: '13:00' };
    expect(absenceWindowProblem('2026-11-03', '12:00', '13:00', lunch)).toMatch(/nghỉ giữa ca/);
    expect(absenceShiftMinutes('11:00', '14:00', lunch)).toBe(120);
  });

  it('ca qua đêm: giờ kết thúc nhỏ hơn giờ bắt đầu là sáng hôm sau', () => {
    const night = { start: '22:00', end: '06:00' };
    expect(absenceWindowProblem('2026-11-24', '23:30', '00:30', night)).toBeNull();
    expect(absenceEndDate('2026-11-24', '23:30', '00:30')).toBe('2026-11-25');
    expect(absenceEndDate('2026-11-24', '07:30', '08:30')).toBe('2026-11-24');
    expect(absencePayload({ employeeId: 'e', date: '2026-11-24', from: '23:30', to: '00:30', reasonId: 'r', description: '' })).toEqual({
      employeeId: 'e',
      fromAt: '2026-11-24T23:30',
      toAt: '2026-11-25T00:30',
      reasonId: 'r',
    });
  });

  it('nút Tạo đơn vắng mặt: đường dẫn điền sẵn ngày và khoảng giờ, đọc lại đúng, tạo hộ kèm nhân viên', () => {
    const item = { kind: 'LATE' as const, from: '07:30', to: '08:30' };
    expect(absenceSuggestionLabel(item)).toBe('đi trễ 07:30 – 08:30');
    const href = absenceSuggestionHref('2026-11-03', item);
    expect(href).toBe('/requests?new=absence&date=2026-11-03&from=07%3A30&to=08%3A30');
    expect(absencePresetFromQuery(href.slice(href.indexOf('?')))).toEqual({ date: '2026-11-03', from: '07:30', to: '08:30', employeeId: '' });
    const proxy = absenceSuggestionHref('2026-11-03', item, 'emp-1');
    expect(absencePresetFromQuery(proxy.slice(proxy.indexOf('?')))?.employeeId).toBe('emp-1');
    expect(absencePresetFromQuery('?new=other&date=2026-11-03&from=07:30&to=08:30')).toBeNull();
    expect(absencePresetFromQuery('?new=absence&date=bad&from=07:30&to=08:30')).toBeNull();
  });

  it('liên kết giải trình công từ danh sách ngày vắng cả ca', () => {
    const href = correctionPresetHref('2026-11-17', 'emp-1');
    expect(correctionPresetFromQuery(href.slice(href.indexOf('?')))).toEqual({ date: '2026-11-17', employeeId: 'emp-1' });
    expect(correctionPresetFromQuery('?new=correction&date=bad')).toBeNull();
    expect(correctionPresetFromQuery('?new=absence&date=2026-11-17')).toBeNull();
  });
});

describe('đơn vắng mặt nhiều khoảng', () => {
  const main = { date: '2026-11-03', from: '07:30', to: '08:30' };
  const extra = (id: string, date: string, from: string, to: string, s: typeof shift | null = shift) => ({ id, date, from, to, shift: s });

  it('thân gửi kèm các khoảng bổ sung; không có khoảng bổ sung thì không có extraRanges', () => {
    const base = { employeeId: 'e', reasonId: 'r', description: '', ...main };
    expect(absencePayload(base)).not.toHaveProperty('extraRanges');
    expect(absencePayload({ ...base, extras: [] })).not.toHaveProperty('extraRanges');
    expect(absencePayload({ ...base, extras: [{ date: '2026-11-04', from: '09:00', to: '10:00' }, { date: '2026-11-24', from: '23:30', to: '00:30' }] })).toMatchObject({
      fromAt: '2026-11-03T07:30',
      toAt: '2026-11-03T08:30',
      extraRanges: [
        { fromAt: '2026-11-04T09:00', toAt: '2026-11-04T10:00' },
        { fromAt: '2026-11-24T23:30', toAt: '2026-11-25T00:30' },
      ],
    });
  });

  it('khoảng gợi ý kế tiếp là ngày liền sau, giữ giờ đi và giờ về', () => {
    expect(nextAbsenceWindow(main)).toEqual({ date: '2026-11-04', from: '07:30', to: '08:30' });
    expect(nextAbsenceWindow({ ...main, date: '2026-11-30' }).date).toBe('2026-12-01');
    expect(nextAbsenceWindow({ ...main, date: '' }).date).toBe('');
  });

  it('kiểm từng khoảng bổ sung theo ca của ngày đó, có tên khoảng trong lỗi', () => {
    expect(absenceExtrasProblem(main, [extra('a', '2026-11-04', '08:00', '09:00')])).toBeNull();
    expect(absenceExtrasProblem(main, [extra('a', '2026-11-04', '08:00', '09:00'), extra('b', '2026-11-05', '06:00', '08:00')])).toMatchObject({
      title: 'Khoảng vắng 3 chưa hợp lệ',
      message: expect.stringMatching(/^Khoảng vắng 3: .*trong ca/),
    });
    expect(absenceExtrasProblem(main, [extra('a', '', '08:00', '09:00')])?.message).toMatch(/Khoảng vắng 2: Chọn ngày/);
    // Ca chưa biết: chỉ kiểm thứ tự giờ.
    expect(absenceExtrasProblem(main, [extra('a', '2026-11-04', '09:00', '08:00', null)])?.message).toMatch(/sau giờ bắt đầu/);
  });

  it('chặn các khoảng chồng giờ nhau, kể cả với khoảng chính', () => {
    expect(absenceExtrasProblem(main, [extra('a', '2026-11-03', '08:00', '09:00')])).toMatchObject({ title: 'Khoảng vắng 1 trùng thời gian' });
    expect(absenceExtrasProblem(main, [extra('a', '2026-11-04', '08:00', '09:00'), extra('b', '2026-11-04', '08:30', '09:30')])?.message).toMatch(
      /Khoảng vắng 2 và Khoảng vắng 3 trùng thời gian/,
    );
    // Liền kề không chồng.
    expect(absenceExtrasProblem(main, [extra('a', '2026-11-03', '08:30', '09:30')])).toBeNull();
  });

  it('tóm tắt đơn nhiều khoảng từ khoảng chính; đơn một khoảng và khoảng nghỉ/làm thêm không phải đơn vắng mặt', () => {
    const range = (id: string, workDate: string, fromAt: string, toAt: string, durationMinutes: number) => ({ id, workDate, fromAt, toAt, durationMinutes, status: 'PENDING' });
    const summary = absenceGroupSummary({
      groupRanges: [
        range('1', '2026-11-03', '2026-11-03T00:30:00.000Z', '2026-11-03T01:30:00.000Z', 60),
        range('2', '2026-11-04', '2026-11-04T02:00:00.000Z', '2026-11-04T02:30:00.000Z', 30),
      ],
    });
    expect(summary).toMatchObject({ count: 2, totalMinutes: 90 });
    expect(summary?.periods).toEqual(['03/11/2026 07:30 -> 03/11/2026 08:30', '04/11/2026 09:00 -> 04/11/2026 09:30']);
    expect(absenceGroupSummary({})).toBeNull();
    expect(absenceGroupSummary({ groupRanges: [range('1', '2026-11-03', '2026-11-03T00:30:00.000Z', '2026-11-03T01:30:00.000Z', 60)] })).toBeNull();
    expect(absenceGroupSummary({ groupRanges: [{ plannedMinutes: 60 }, { plannedMinutes: 60 }] })).toBeNull();
    expect(absenceGroupSummary({ groupRanges: [{ duration: 1 }, { duration: 1 }] })).toBeNull();
  });
});
