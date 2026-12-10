import { calculateAttendance, type Punch } from './attendance-calculation';
import { splitAbsences, workedWithAbsences, type AbsenceShiftSpan, type DayAbsenceInput } from './absence-day';
import { resolveDayOutcome, type DayShiftBounds } from './timesheet-day';

/** Giờ Việt Nam (UTC+7) ngày 2026-12-10. */
const at = (hour: number, minute = 0) => Date.UTC(2026, 11, 10, hour - 7, minute);
const iso = (ms: number) => new Date(ms).toISOString();

/** Ca sáng 07:30-11:30, không nghỉ trưa, không ân hạn. */
const makeShift = (grace = 0): DayShiftBounds => ({
  startMs: at(7, 30),
  endMs: at(11, 30),
  breakStartMs: null,
  breakEndMs: null,
  graceLateMinutes: grace,
  graceEarlyMinutes: grace,
});
const window = (grace = 0) => ({
  start: iso(at(7, 30)),
  end: iso(at(11, 30)),
  breakStart: null,
  breakEnd: null,
  breakMinutes: 0,
  graceLateMinutes: grace,
  graceEarlyMinutes: grace,
});

const absence = (from: [number, number], to: [number, number], flags: { paid?: boolean; countsAsWork?: boolean }): DayAbsenceInput => ({
  interval: { startMs: at(...from), endMs: at(...to) },
  paid: flags.paid ?? false,
  countsAsWork: flags.countsAsWork ?? false,
});

/** Tính cả ngày từ giờ chấm vào/ra (giờ, phút) và các đơn vắng mặt, đi qua đúng đường calculateAttendance + resolveDayOutcome. */
function day(punch: { in?: [number, number]; out?: [number, number] }, absences: DayAbsenceInput[] = [], grace = 0) {
  const punches: Punch[] = [];
  if (punch.in) punches.push({ id: 'a', kind: 'IN', at: iso(at(...punch.in)) });
  if (punch.out) punches.push({ id: 'b', kind: 'OUT', at: iso(at(...punch.out)) });
  const calc = calculateAttendance(punches, window(grace));
  return resolveDayOutcome({
    off: false,
    holiday: false,
    holidayPaid: false,
    shift: makeShift(grace),
    scheduledMinutes: calc.scheduledMinutes,
    workedMinutes: calc.workedMinutes,
    lateMinutes: calc.lateMinutes,
    earlyMinutes: calc.earlyMinutes,
    firstInMs: calc.firstIn ? Date.parse(calc.firstIn) : null,
    lastOutMs: calc.lastOut ? Date.parse(calc.lastOut) : null,
    anomalies: calc.anomalies,
    leaves: [],
    trips: [],
    absences,
    sessions: calc.sessions.map((s) => ({ startMs: Date.parse(s.start), endMs: Date.parse(s.end) })),
  });
}

describe('đơn vắng mặt: các tình huống bắt buộc (ca 07:30-11:30)', () => {
  it('1a. vào 08:30 và có đơn vắng 07:30-08:30 (bận việc gia đình): vắng có phép, KHÔNG đi trễ', () => {
    const r = day({ in: [8, 30], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: false })]);
    expect(r.lateMinutes).toBe(0);
    expect(r.earlyMinutes).toBe(0);
    expect(r.absence).toEqual({ workMinutes: 0, paidMinutes: 0, unpaidMinutes: 60, authorizedMinutes: 60 });
    expect(r.workedMinutes).toBe(180);
    expect(r.paidMinutes).toBe(180);
  });

  it('1b. cùng giờ vào 08:30 nhưng KHÔNG có đơn: vắng không phép, đi trễ 60 phút như trước', () => {
    const r = day({ in: [8, 30], out: [11, 30] });
    expect(r.lateMinutes).toBe(60);
    expect(r.absence).toBeNull();
    expect(r.workedMinutes).toBe(180);
    expect(r.paidMinutes).toBe(180);
    // Vắng không phép = phần trễ + sớm không được đơn phủ.
    expect(r.lateMinutes + r.earlyMinutes).toBe(60);
  });

  it('1c. lý do vắng có phép hưởng lương: khoảng đơn được trả lương nhưng không tính công', () => {
    const r = day({ in: [8, 30], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: true })]);
    expect(r.absence).toEqual({ workMinutes: 0, paidMinutes: 60, unpaidMinutes: 0, authorizedMinutes: 60 });
    expect(r.workedMinutes).toBe(180);
    expect(r.paidMinutes).toBe(240);
    expect(r.lateMinutes).toBe(0);
  });

  it('2. đơn vắng 07:30-08:30 nhưng chấm vào 08:31: đi trễ 1 phút (tính từ giờ kết thúc đơn), không phải 61', () => {
    const r = day({ in: [8, 31], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: false })]);
    expect(r.lateMinutes).toBe(1);
    expect(r.absence?.unpaidMinutes).toBe(60);
  });

  it('2b. ân hạn của ca vẫn áp dụng sau khi tính từ giờ kết thúc đơn', () => {
    const inside = day({ in: [8, 35], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: false })], 5);
    expect(inside.lateMinutes).toBe(0);
    const outside = day({ in: [8, 36], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: false })], 5);
    expect(outside.lateMinutes).toBe(6);
  });

  it('3. đơn vắng giữa ca 09:00-10:00 (việc cá nhân, không tính công): loại 1 giờ khỏi thời gian làm việc dù vẫn chấm suốt ca', () => {
    const unpaid = day({ in: [7, 30], out: [11, 30] }, [absence([9, 0], [10, 0], { paid: false })]);
    expect(unpaid.workedMinutes).toBe(180);
    expect(unpaid.paidMinutes).toBe(180);
    expect(unpaid.lateMinutes).toBe(0);
    expect(unpaid.earlyMinutes).toBe(0);
    expect(unpaid.absence).toEqual({ workMinutes: 0, paidMinutes: 0, unpaidMinutes: 60, authorizedMinutes: 60 });
    // Có lương hay không tuỳ cấu hình lý do: có lương thì được trả đủ ca nhưng vẫn không tính công.
    const paid = day({ in: [7, 30], out: [11, 30] }, [absence([9, 0], [10, 0], { paid: true })]);
    expect(paid.workedMinutes).toBe(180);
    expect(paid.paidMinutes).toBe(240);
    expect(paid.absence?.paidMinutes).toBe(60);
  });

  it('4. đơn vắng 07:30-08:30 đi việc công ty (tính công, có lương): khoảng đó vẫn tính công và có lương', () => {
    const r = day({ in: [8, 30], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: true, countsAsWork: true })]);
    expect(r.absence).toEqual({ workMinutes: 60, paidMinutes: 0, unpaidMinutes: 0, authorizedMinutes: 60 });
    expect(r.workedMinutes).toBe(240);
    expect(r.paidMinutes).toBe(240);
    expect(r.lateMinutes).toBe(0);
  });

  it('4b. đoạn tính công trùng giờ chấm công không bị cộng hai lần', () => {
    const r = day({ in: [7, 30], out: [11, 30] }, [absence([9, 0], [10, 0], { paid: true, countsAsWork: true })]);
    expect(r.workedMinutes).toBe(240);
    expect(r.paidMinutes).toBe(240);
  });

  it('4c. tính công luôn kéo theo có lương dù cờ paid ghi false', () => {
    const r = day({ in: [8, 30], out: [11, 30] }, [absence([7, 30], [8, 30], { paid: false, countsAsWork: true })]);
    expect(r.paidMinutes).toBe(240);
    expect(r.absence?.workMinutes).toBe(60);
  });
});

describe('đơn vắng mặt: biên', () => {
  it('đơn phủ liền tới hết ca: về sớm tính từ giờ bắt đầu đơn', () => {
    const absent = [absence([10, 30], [11, 30], { paid: false })];
    expect(day({ in: [7, 30], out: [10, 30] }, absent).earlyMinutes).toBe(0);
    expect(day({ in: [7, 30], out: [10, 20] }, absent).earlyMinutes).toBe(10);
    // Không có đơn: ra 10:30 là về sớm 60 phút.
    expect(day({ in: [7, 30], out: [10, 30] }).earlyMinutes).toBe(60);
  });

  it('đơn nhiều đoạn trong ngày: đầu ca, giữa ca, cuối ca', () => {
    const r = day({ in: [8, 0], out: [11, 0] }, [
      absence([7, 30], [8, 0], { paid: false }),
      absence([9, 0], [9, 30], { paid: true }),
      absence([11, 0], [11, 30], { paid: true, countsAsWork: true }),
    ]);
    expect(r.lateMinutes).toBe(0);
    expect(r.earlyMinutes).toBe(0);
    expect(r.absence).toEqual({ workMinutes: 30, paidMinutes: 30, unpaidMinutes: 30, authorizedMinutes: 90 });
    // Chấm 08:00-11:00 = 180, trừ 30 phút giữa ca = 150, cộng 30 phút tính công cuối ca = 180; trả lương thêm 30 phút có phép hưởng lương.
    expect(r.workedMinutes).toBe(180);
    expect(r.paidMinutes).toBe(210);
  });

  it('đoạn vắng chồng giờ: nhóm ưu tiên cao thắng (tính công > có lương > không lương), không đếm trùng', () => {
    const span: AbsenceShiftSpan = { startMs: at(7, 30), endMs: at(11, 30), breakStartMs: null, breakEndMs: null };
    const r = splitAbsences(span, [
      absence([8, 0], [9, 0], { paid: false }),
      absence([8, 30], [9, 30], { paid: true }),
      absence([9, 0], [10, 0], { paid: true, countsAsWork: true }),
    ]).breakdown;
    expect(r).toEqual({ workMinutes: 60, paidMinutes: 30, unpaidMinutes: 30, authorizedMinutes: 120 });
  });

  it('đoạn vắng nằm ngoài ca không có ảnh hưởng; đoạn lấn ra ngoài ca chỉ tính phần trong ca', () => {
    const span: AbsenceShiftSpan = { startMs: at(7, 30), endMs: at(11, 30), breakStartMs: null, breakEndMs: null };
    expect(splitAbsences(span, [absence([12, 0], [13, 0], { paid: false })]).breakdown.authorizedMinutes).toBe(0);
    expect(splitAbsences(span, [absence([7, 0], [8, 0], { paid: false })]).breakdown.unpaidMinutes).toBe(30);
  });

  it('giờ nghỉ trưa không tính vào phút vắng', () => {
    const lunch: AbsenceShiftSpan = { startMs: at(8), endMs: at(17), breakStartMs: at(12), breakEndMs: at(13) };
    expect(splitAbsences(lunch, [absence([11, 0], [14, 0], { paid: false })]).breakdown.unpaidMinutes).toBe(120);
    const worked = workedWithAbsences(lunch, [{ startMs: at(8), endMs: at(17) }], [absence([11, 0], [14, 0], { paid: false })]);
    expect(worked.minutes).toBe(480 - 120);
  });

  it('vắng cả ca: không còn bất thường chấm công, không trễ/sớm', () => {
    const r = day({}, [absence([7, 30], [11, 30], { paid: true })]);
    expect(r.fullyCovered).toBe(true);
    expect(r.paidMinutes).toBe(240);
    expect(r.lateMinutes + r.earlyMinutes).toBe(0);
  });

  it('không có đơn vắng mặt: kết quả như trước (phút làm việc giữ nguyên, absence null)', () => {
    const r = day({ in: [7, 30], out: [11, 30] });
    expect(r).toMatchObject({ workedMinutes: 240, paidMinutes: 240, lateMinutes: 0, earlyMinutes: 0, absence: null });
  });

  it('ngày nghỉ (OFF) hoặc không có ca: đơn vắng mặt không có tác dụng', () => {
    const base = {
      holiday: false,
      holidayPaid: false,
      scheduledMinutes: 0,
      workedMinutes: 0,
      lateMinutes: 0,
      earlyMinutes: 0,
      firstInMs: null,
      lastOutMs: null,
      anomalies: [],
      leaves: [],
      trips: [],
      absences: [absence([7, 30], [8, 30], { paid: true })],
      sessions: [],
    };
    expect(resolveDayOutcome({ ...base, off: true, shift: makeShift() })).toMatchObject({ paidMinutes: 0, absence: null });
    expect(resolveDayOutcome({ ...base, off: false, shift: null })).toMatchObject({ paidMinutes: 0, absence: null });
  });
});
