import {
  absenceEndDate,
  absencePayload,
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
