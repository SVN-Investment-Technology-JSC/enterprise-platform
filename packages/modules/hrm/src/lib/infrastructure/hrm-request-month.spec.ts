import { requestDateRange } from './hrm-request-month.js';

describe('request month', () => {
  it('takes the date range from the date columns of each kind', () => {
    expect(requestDateRange('leave', { from_date: '2026-10-30', to_date: '2026-10-31' })).toEqual({ from: '2026-10-30', to: '2026-10-31' });
    expect(requestDateRange('ot', { work_date: '2026-10-05' })).toEqual({ from: '2026-10-05', to: '2026-10-05' });
    expect(requestDateRange('correction', { request_date: new Date(2026, 9, 5) })).toEqual({ from: '2026-10-05', to: '2026-10-05' });
    expect(requestDateRange('profile_correction', {})).toBeNull();
  });

  it('uses the Vietnam date of timestamps for custom requests', () => {
    expect(requestDateRange('custom', { from_at: '2026-10-31T20:00:00Z', to_at: '2026-10-31T21:00:00Z' })).toEqual({
      from: '2026-11-01',
      to: '2026-11-01',
    });
    expect(requestDateRange('custom', {})).toBeNull();
  });

  it('requests can run over several months: the range keeps both ends (no more one-month rule)', () => {
    expect(requestDateRange('business_trip', { from_date: '2026-10-30', to_date: '2026-11-02' })).toEqual({ from: '2026-10-30', to: '2026-11-02' });
    expect(requestDateRange('leave', { from_date: '2026-12-28', to_date: '2027-01-03' })).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    // Ngày đảo ngược vẫn được sắp lại.
    expect(requestDateRange('leave', { from_date: '2026-11-02', to_date: '2026-10-30' })).toEqual({ from: '2026-10-30', to: '2026-11-02' });
  });
});
