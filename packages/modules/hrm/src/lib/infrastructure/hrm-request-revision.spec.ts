import {
  NOT_REVISABLE_REASON,
  changeLines,
  currentCorrectionPunches,
  describeRequest,
  diffDescribed,
  formatDateTimeVn,
  hasRevisionFields,
  isRevisableKind,
  parseRevisionPunches,
} from './hrm-request-revision.js';

describe('người duyệt sửa đơn / người nộp gửi lại: hàm thuần', () => {
  const NOW = Date.parse('2026-12-01T10:00:00+07:00');

  it('chỉ năm loại đơn sửa được; các loại còn lại có lý do bằng tiếng Việt', () => {
    for (const kind of ['correction', 'ot', 'business_trip', 'leave', 'shift_change'] as const)
      expect(isRevisableKind(kind)).toBe(true);
    for (const kind of ['advance', 'profile_correction', 'custom'] as const) {
      expect(isRevisableKind(kind)).toBe(false);
      expect(NOT_REVISABLE_REASON[kind]).toMatch(/[ạ-ỹ]/);
    }
  });

  it('gửi lại chỉ kèm ghi chú không phải là sửa nội dung', () => {
    expect(hasRevisionFields({ note: 'Đã bổ sung' })).toBe(false);
    expect(hasRevisionFields({ approve: true, expectedUpdatedAt: 'x' })).toBe(false);
    expect(hasRevisionFields({ description: '' })).toBe(true);
    expect(hasRevisionFields({ punches: [] })).toBe(true);
    expect(hasRevisionFields(null)).toBe(false);
  });

  it('ngày giờ theo giờ Việt Nam dd/MM/yyyy HH:mm; trống ghi rõ', () => {
    expect(formatDateTimeVn('2026-11-30T10:05:00Z')).toBe('30/11/2026 17:05');
    expect(formatDateTimeVn(new Date('2026-11-30T17:00:00Z'))).toBe('01/12/2026 00:00');
    expect(formatDateTimeVn(null)).toBe('(trống)');
  });

  it('so trước / sau: chỉ các trường đổi, theo nhãn tiếng Việt', () => {
    const before = describeRequest('correction', {
      new_check_in_at: null,
      new_check_out_at: '2026-11-30T10:00:00Z',
      reason_name: 'Quên chấm',
      reason: 'Quên chấm ra',
    });
    const after = describeRequest('correction', {
      new_check_in_at: null,
      new_check_out_at: '2026-11-30T10:30:00Z',
      reason_name: 'Quên chấm',
      reason: 'Quên chấm ra',
    });
    const changes = diffDescribed(before, after);
    expect(changes).toEqual([
      { field: 'newCheckOutAt', label: 'Giờ ra đề nghị', before: '30/11/2026 17:00', after: '30/11/2026 17:30' },
    ]);
    expect(changeLines(changes)).toBe('- Giờ ra đề nghị: 30/11/2026 17:00 → 30/11/2026 17:30');
  });

  it('thời gian đơn OT cũ (không có mốc) ghi theo ngày và giờ', () => {
    const [period] = describeRequest('ot', { work_date: '2027-01-04', start_time: '18:00:00', end_time: '19:00:00', planned_minutes: 60 });
    expect(period.value).toBe('04/01/2027 18:00 - 19:00');
  });

  it('mốc giờ giải trình khi sửa: một mốc như khi tạo đơn; đơn cũ đủ giờ vào và ra giữ được hai mốc khác loại', () => {
    const out = [{ kind: 'OUT', at: '2026-11-30T17:30:00+07:00' }];
    expect(parseRevisionPunches(out, false, NOW)).toEqual([{ kind: 'OUT', at: '2026-11-30T10:30:00.000Z' }]);
    const both = [{ kind: 'IN', at: '2026-11-30T08:00:00+07:00' }, ...out];
    expect(() => parseRevisionPunches(both, false, NOW)).toThrow('một giờ vào hoặc một giờ ra');
    expect(parseRevisionPunches(both, true, NOW)).toHaveLength(2);
    expect(() => parseRevisionPunches([...out, ...out], true, NOW)).toThrow('chỉ khai báo một lần');
    expect(() => parseRevisionPunches([], false, NOW)).toThrow('Cần nhập giờ vào hoặc giờ ra');
    expect(() => parseRevisionPunches([{ kind: 'OUT', at: '2026-12-02T17:00:00+07:00' }], false, NOW)).toThrow('tương lai');
  });

  it('mốc giờ hiện có của đơn giải trình: theo mốc, đơn cũ một mốc, đơn cũ đủ giờ vào và ra, đơn cũ trống', () => {
    const punch = { kind: 'IN' as const, at: '2026-11-30T01:00:00.000Z' };
    expect(currentCorrectionPunches({ corrected_sessions: [punch] })).toEqual([punch]);
    expect(currentCorrectionPunches({ corrected_sessions: null, new_check_out_at: '2026-11-30T10:00:00Z' })).toEqual([
      { kind: 'OUT', at: '2026-11-30T10:00:00.000Z' },
    ]);
    expect(
      currentCorrectionPunches({
        corrected_sessions: [{ start: '08:00', end: '17:00' }],
        new_check_in_at: '2026-11-30T01:00:00Z',
        new_check_out_at: '2026-11-30T10:00:00Z',
      }),
    ).toHaveLength(2);
    expect(currentCorrectionPunches({ corrected_sessions: null, new_check_in_at: null, new_check_out_at: null })).toEqual([]);
  });
});
