import { appliedDateRange } from './approvals-model';

describe('appliedDateRange: khoảng ngày áp dụng của đơn', () => {
  const base = { created: '2026-11-30T02:00:00.000Z' };
  it('nghỉ phép / công tác: từ ngày - đến ngày (mốc giờ UTC đổi sang ngày giờ Việt Nam)', () => {
    expect(appliedDateRange({ ...base, fromDate: '2026-12-09T00:30:00.000Z', toDate: '2026-12-10T10:00:00.000Z' })).toEqual({ from: '2026-12-09', to: '2026-12-10' });
    // 00:00 giờ VN = 17:00 UTC của ngày hôm trước: vẫn phải ra đúng ngày áp dụng.
    expect(appliedDateRange({ ...base, fromDate: '2026-12-08T17:00:00.000Z', toDate: '2026-12-08T17:00:00.000Z' })).toEqual({ from: '2026-12-09', to: '2026-12-09' });
  });
  it('làm thêm giờ theo ngày làm, giải trình công theo ngày giải trình', () => {
    expect(appliedDateRange({ ...base, workDate: '2026-03-05' })).toEqual({ from: '2026-03-05', to: '2026-03-05' });
    expect(appliedDateRange({ ...base, requestDate: '2026-11-06' })).toEqual({ from: '2026-11-06', to: '2026-11-06' });
  });
  it('không có ngày áp dụng thì dùng ngày gửi; đến ngày nhỏ hơn từ ngày thì kẹp lại', () => {
    expect(appliedDateRange({ ...base })).toEqual({ from: '2026-11-30', to: '2026-11-30' });
    expect(appliedDateRange({ ...base, fromDate: '2026-12-10', toDate: '2026-12-09' })).toEqual({ from: '2026-12-10', to: '2026-12-10' });
  });
});
