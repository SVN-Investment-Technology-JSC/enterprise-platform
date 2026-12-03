import {
  createdRangeLabel,
  isCreatedRangeActive,
  matchCreatedRange,
  parseCreatedRange,
  resolveCreatedRange,
} from './project-created-range';

describe('lọc dự án theo ngày tạo', () => {
  const today = new Date(2026, 11, 3, 10, 0); // 03/12/2026 giờ máy

  it('các khoảng chọn sẵn tính theo hôm nay, gồm cả hai đầu', () => {
    expect(resolveCreatedRange({ preset: 'today' }, today)).toEqual({ from: '2026-12-03', to: '2026-12-03' });
    expect(resolveCreatedRange({ preset: 'last_7_days' }, today)).toEqual({ from: '2026-11-27', to: '2026-12-03' });
    expect(resolveCreatedRange({ preset: 'last_30_days' }, today)).toEqual({ from: '2026-11-04', to: '2026-12-03' });
    expect(resolveCreatedRange({ preset: 'this_month' }, today)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(resolveCreatedRange({ preset: 'last_month' }, today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(resolveCreatedRange({ preset: 'this_year' }, today)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(resolveCreatedRange({ preset: 'last_month' }, new Date(2027, 0, 15))).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('tự nhập: một đầu cũng lọc được; nhập ngược thì đổi chỗ', () => {
    expect(resolveCreatedRange({ preset: 'custom', from: '2026-12-01' }, today)).toEqual({ from: '2026-12-01', to: undefined });
    expect(resolveCreatedRange({ preset: 'custom', from: '2026-12-05', to: '2026-12-01' }, today)).toEqual({
      from: '2026-12-01',
      to: '2026-12-05',
    });
    expect(isCreatedRangeActive({ preset: 'custom' })).toBe(false);
    expect(isCreatedRangeActive({ preset: '' })).toBe(false);
  });

  it('so theo ngày ở giờ máy; thiếu ngày tạo thì loại khi đang lọc', () => {
    const range = { preset: 'custom' as const, from: '2026-12-01', to: '2026-12-02' };
    expect(matchCreatedRange(new Date(2026, 11, 2, 23, 30).toISOString(), range, today)).toBe(true);
    expect(matchCreatedRange(new Date(2026, 11, 3, 0, 10).toISOString(), range, today)).toBe(false);
    expect(matchCreatedRange(new Date(2026, 10, 30, 23, 59).toISOString(), range, today)).toBe(false);
    expect(matchCreatedRange(undefined, range, today)).toBe(false);
    expect(matchCreatedRange(undefined, { preset: '' }, today)).toBe(true);
  });

  it('chữ trên nút và đọc lại bản lưu', () => {
    expect(createdRangeLabel({ preset: '' })).toBe('Ngày tạo');
    expect(createdRangeLabel({ preset: 'this_month' })).toBe('Ngày tạo: Tháng này');
    expect(createdRangeLabel({ preset: 'custom', from: '2026-12-01', to: '2026-12-03' })).toBe('Ngày tạo: 01/12/2026 – 03/12/2026');
    expect(createdRangeLabel({ preset: 'custom', to: '2026-12-03' })).toBe('Ngày tạo: đến 03/12/2026');
    expect(parseCreatedRange({ preset: 'last_7_days', from: 'x' })).toEqual({ preset: 'last_7_days' });
    expect(parseCreatedRange({ preset: 'custom', from: '2026-12-01', to: 'hỏng' })).toEqual({ preset: 'custom', from: '2026-12-01' });
    expect(parseCreatedRange({ preset: 'lạ' })).toEqual({ preset: '' });
    expect(parseCreatedRange(null)).toEqual({ preset: '' });
  });
});
