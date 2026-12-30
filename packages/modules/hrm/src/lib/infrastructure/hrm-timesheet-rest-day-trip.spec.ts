import { calculateTimesheet } from './hrm-timesheet-calculation';
import { restDayTripAllowance } from './hrm-trip-allowance';

/**
 * Công tác vào ngày nghỉ tuần / ngày lễ (đơn đã duyệt): dòng công lưu BUSINESS_TRIP (hiện CT), số công giữ theo loại ngày
 * (ngày nghỉ 0 công), loại ngày thật ở snapshot.dayKind, và ngày đó vẫn được tính công tác phí.
 */
const SUN = '2026-10-04'; // Chủ nhật, chưa phân ca
const MON = '2026-10-05';
const RATE = {
  id: 'rate-1',
  trip_type: 'DOMESTIC',
  daily_amount: 300000,
  effective_from: '2026-01-01',
  effective_to: null,
  status: 'ACTIVE',
  note: null,
  created_at: '2026-01-01T00:00:00.000Z',
};
const trip = (id: string, date: string, over: Record<string, unknown> = {}) => ({
  id,
  employee_id: 'emp-1',
  destination: 'Hải Phòng',
  business_trip_type: 'DOMESTIC',
  from_date: date,
  to_date: date,
  from_at: null,
  to_at: null,
  ...over,
});

async function run(opts: {
  date: string;
  trips: Record<string, unknown>[];
  calendar?: { day_kind: string; paid: boolean };
  ot?: Record<string, unknown>[];
}) {
  const { date } = opts;
  const calls: { sql: string; params: unknown[] }[] = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const rows = (found: unknown[]) => ({ rows: found, rowCount: found.length });
      if (sql.includes('FROM hrm_schema.timesheet_periods'))
        return rows([{ id: 'period-1', status: 'OPEN', from_date: date, to_date: date }]);
      if (sql.includes('generate_series'))
        return rows([{ date, day_kind: opts.calendar?.day_kind ?? null, holiday_paid: opts.calendar?.paid ?? null }]);
      if (sql.includes('FROM hrm_schema.timesheets t')) return rows([]);
      if (sql.includes('FROM hrm_schema.employee_profiles'))
        return rows([{ employee_id: 'emp-1', join_date: '2026-01-01', inactive_from: null }]);
      if (sql.includes('FROM hrm_schema.business_trip_allowance_rates')) return rows([RATE]);
      if (sql.includes('FROM hrm_schema.business_trip_requests')) return rows(opts.trips);
      if (sql.includes('FROM hrm_schema.ot_requests')) return rows(opts.ot ?? []);
      if (sql.includes('count(*)::int AS count')) return rows([{ count: 1, abnormal: 0 }]);
      return rows([]);
    }),
  };
  await calculateTimesheet(db as never, 't', 'period-1');
  const upserts = calls.filter((c) => c.sql.includes('INSERT INTO hrm_schema.timesheets'));
  expect(upserts).toHaveLength(1);
  const p = upserts[0].params;
  return {
    scheduled: p[8],
    paid: p[10],
    ot: p[11],
    units: p[14],
    status: p[15],
    tripId: p[7],
    snapshot: JSON.parse(p[16] as string),
  };
}

describe('tính công: công tác vào ngày nghỉ / lễ', () => {
  it('Chủ nhật chưa phân ca có đơn công tác: BUSINESS_TRIP, 0 công, trọn một ngày công tác phí, dayKind OFF', async () => {
    const r = await run({ date: SUN, trips: [trip('trip-1', SUN)] });
    expect(r).toMatchObject({ scheduled: 0, paid: 0, units: 0, status: 'BUSINESS_TRIP', tripId: 'trip-1' });
    expect(r.snapshot).toMatchObject({
      dayKind: 'OFF',
      anomalies: [],
      tripIds: ['trip-1'],
      tripAllowanceAmount: 300000,
      tripAllowance: [{ requestId: 'trip-1', tripType: 'DOMESTIC', ratio: 1, rate: 300000, amount: 300000 }],
    });
  });

  it('có đơn tăng ca đã duyệt: giờ tăng ca như cũ, số công vẫn 0', async () => {
    const r = await run({
      date: SUN,
      trips: [trip('trip-1', SUN)],
      ot: [
        {
          id: 'ot-1',
          employee_id: 'emp-1',
          the_date: SUN,
          work_date: SUN,
          approved_minutes: 120,
          ot_rate_multiplier: 2,
          paid: true,
          starts_at: `${SUN}T01:00:00.000Z`,
          ends_at: `${SUN}T03:00:00.000Z`,
        },
      ],
    });
    expect(r).toMatchObject({ status: 'BUSINESS_TRIP', ot: 120, units: 0, paid: 0 });
    expect(r.snapshot).toMatchObject({ weightedOtMinutes: 240, tripAllowanceAmount: 300000 });
  });

  it('hai đơn cùng ngày nghỉ (về sáng, đi chiều): chia đều một ngày công tác phí', async () => {
    const r = await run({ date: SUN, trips: [trip('a', SUN), trip('b', SUN)] });
    expect(r.status).toBe('BUSINESS_TRIP');
    expect(r.snapshot.tripAllowanceAmount).toBe(300000);
    expect(r.snapshot.tripAllowance.map((t: { ratio: number }) => t.ratio)).toEqual([0.5, 0.5]);
  });

  it('ngày lễ không lương, không ca, có công tác: BUSINESS_TRIP, 0 công, có công tác phí, dayKind HOLIDAY', async () => {
    const r = await run({ date: MON, calendar: { day_kind: 'HOLIDAY', paid: false }, trips: [trip('trip-1', MON)] });
    expect(r).toMatchObject({ status: 'BUSINESS_TRIP', units: 0, paid: 0 });
    expect(r.snapshot).toMatchObject({ dayKind: 'HOLIDAY', tripAllowanceAmount: 300000 });
  });

  it('ngày nghỉ không có công tác vẫn là OFF, không có công tác phí; tính lại cho cùng kết quả', async () => {
    const r = await run({ date: SUN, trips: [] });
    expect(r).toMatchObject({ status: 'OFF', units: 0 });
    expect(r.snapshot).toMatchObject({ tripAllowance: [], tripAllowanceAmount: 0 });
    const a = await run({ date: SUN, trips: [trip('trip-1', SUN)] });
    const b = await run({ date: SUN, trips: [trip('trip-1', SUN)] });
    expect(a).toEqual(b);
  });
});

describe('restDayTripAllowance', () => {
  const rates = [{ tripType: 'DOMESTIC' as const, dailyAmount: 300000, effectiveFrom: '2026-01-01', effectiveTo: null }];
  it('trọn một ngày; chưa có mức thì 0 và rate null; không có đơn thì rỗng', () => {
    expect(restDayTripAllowance(rates, SUN, [{ requestId: 'a', tripType: 'DOMESTIC' }])).toEqual([
      { requestId: 'a', tripType: 'DOMESTIC', ratio: 1, rate: 300000, amount: 300000 },
    ]);
    expect(restDayTripAllowance(rates, SUN, [{ requestId: 'a', tripType: 'OVERSEAS' }])).toEqual([
      { requestId: 'a', tripType: 'OVERSEAS', ratio: 1, rate: null, amount: 0 },
    ]);
    expect(restDayTripAllowance(rates, SUN, [])).toEqual([]);
  });
});
