import {
  calculateAttendance,
  distanceMeters,
  type ShiftWindow,
} from './attendance-calculation';

const shift: ShiftWindow = {
  start: '2026-09-26T01:00:00Z',
  end: '2026-09-26T10:00:00Z',
  breakStart: '2026-09-26T05:00:00Z',
  breakEnd: '2026-09-26T06:00:00Z',
  breakMinutes: 60,
  graceLateMinutes: 5,
  graceEarlyMinutes: 5,
};
const punches = (times: string[]) =>
  times.map((at, i) => ({
    id: String(i),
    kind: (i % 2 ? 'OUT' : 'IN') as 'IN' | 'OUT',
    at: `2026-09-26T${at}:00Z`,
  }));
describe('attendance calculation', () => {
  it('sums sessions without double deducting a break or paying gaps', () => {
    const result = calculateAttendance(
      punches(['01:00', '03:00', '04:00', '05:00', '06:00', '10:00']),
      shift,
    );
    expect(result.workedMinutes).toBe(420);
    expect(result.scheduledMinutes).toBe(480);
    expect(result.anomalies).toEqual([]);
  });
  it('clips early arrival and overtime to the assigned shift', () => {
    expect(
      calculateAttendance(punches(['00:30', '12:00']), shift).workedMinutes,
    ).toBe(480);
  });
  it('does not fabricate work from missing punches or missing shifts', () => {
    expect(calculateAttendance(punches(['01:00']), shift)).toMatchObject({
      workedMinutes: 0,
      openSession: true,
      anomalies: ['MISSING_OUT'],
    });
    expect(
      calculateAttendance(punches(['01:00', '10:00']), null),
    ).toMatchObject({ workedMinutes: 0, anomalies: ['NO_SHIFT'] });
  });
  it('calculates overnight sessions and both late and early minutes', () => {
    const result = calculateAttendance(
      [
        { id: '1', kind: 'IN', at: '2026-09-26T15:15:00Z' },
        { id: '2', kind: 'OUT', at: '2026-09-26T22:50:00Z' },
      ],
      {
        start: '2026-09-26T15:00:00Z',
        end: '2026-09-26T23:00:00Z',
        breakMinutes: 0,
        graceLateMinutes: 5,
        graceEarlyMinutes: 5,
      },
    );
    expect(result).toMatchObject({
      workedMinutes: 455,
      scheduledMinutes: 480,
      lateMinutes: 15,
      earlyMinutes: 10,
    });
  });
  it('đi trễ / về sớm tính theo phút trên đồng hồ: 7:30 chưa trễ, 7:31 mới trễ; 17:00 không sớm, 16:59 mới sớm', () => {
    // Ca 7:30-17:00 giờ Việt Nam (00:30Z-10:00Z), không cho phép trễ/sớm.
    const exact: ShiftWindow = { start: '2026-09-26T00:30:00Z', end: '2026-09-26T10:00:00Z', breakMinutes: 0, graceLateMinutes: 0, graceEarlyMinutes: 0 };
    const day = (inAt: string, outAt: string) =>
      calculateAttendance(
        [
          { id: '1', kind: 'IN', at: `2026-09-26T${inAt}Z` },
          { id: '2', kind: 'OUT', at: `2026-09-26T${outAt}Z` },
        ],
        exact,
      );
    expect(day('00:30:00', '10:00:00')).toMatchObject({ lateMinutes: 0, earlyMinutes: 0, status: 'VALID' });
    expect(day('00:30:59', '10:00:30')).toMatchObject({ lateMinutes: 0, earlyMinutes: 0, status: 'VALID' });
    expect(day('00:31:00', '10:00:00')).toMatchObject({ lateMinutes: 1, earlyMinutes: 0, status: 'LATE' });
    expect(day('00:30:00', '09:59:59')).toMatchObject({ lateMinutes: 0, earlyMinutes: 1, status: 'EARLY_LEAVE' });
    expect(day('00:30:00', '09:59:00')).toMatchObject({ lateMinutes: 0, earlyMinutes: 1 });
    expect(day('00:45:30', '09:50:10')).toMatchObject({ lateMinutes: 15, earlyMinutes: 10 });
  });
  it('flags contradictory events instead of silently overwriting raw punches', () => {
    expect(
      calculateAttendance(
        [
          { id: '1', kind: 'OUT', at: shift.start },
          { id: '2', kind: 'IN', at: shift.end },
          { id: '3', kind: 'IN', at: '2026-09-26T11:00:00Z' },
        ],
        shift,
      ).anomalies,
    ).toEqual(['OUT_WITHOUT_IN', 'DUPLICATE_IN', 'MISSING_OUT']);
  });
  it('cho phép sự kiện AUTO đè lên sự kiện chấm công thực tế, không sinh DUPLICATE_IN hay OUT_WITHOUT_IN', () => {
    const mixed = [
      { id: '1', kind: 'IN' as const, at: '2026-09-26T01:00:00Z', auto: true },
      { id: '2', kind: 'IN' as const, at: '2026-09-26T01:07:00Z', auto: false }, // vân tay thật trễ 7 phút
      { id: '3', kind: 'OUT' as const, at: '2026-09-26T10:00:00Z', auto: true },
      { id: '4', kind: 'OUT' as const, at: '2026-09-26T10:00:00Z', auto: false }, // vân tay thật
    ];
    const result = calculateAttendance(mixed, shift);
    expect(result.anomalies).toEqual([]);
    expect(result.workedMinutes).toBe(480);
    expect(result.firstIn).toBe('2026-09-26T01:00:00Z');
    expect(result.lastOut).toBe('2026-09-26T10:00:00Z');
    expect(result.lateMinutes).toBe(0);
    expect(result.earlyMinutes).toBe(0);
    expect(result.status).toBe('VALID');
  });
  it('measures a GPS radius in meters', () => {
    expect(
      distanceMeters(
        { latitude: 0, longitude: 0 },
        { latitude: 0, longitude: 0 },
      ),
    ).toBe(0);
    expect(
      distanceMeters(
        { latitude: 0, longitude: 0 },
        { latitude: 0.001, longitude: 0 },
      ),
    ).toBeCloseTo(111.19, 1);
  });
});
