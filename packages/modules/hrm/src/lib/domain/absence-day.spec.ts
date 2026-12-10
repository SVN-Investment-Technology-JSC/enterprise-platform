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

/** Tính một ngày từ danh sách phiên chấm công [giờ vào, giờ ra] (giờ, phút; giờ có thể > 24 cho ca qua đêm). */
function dayOf(opts: {
  start: [number, number];
  end: [number, number];
  brk?: [[number, number], [number, number]];
  sessions: [[number, number], [number, number]][];
  absences?: DayAbsenceInput[];
  grace?: number;
  evaluateAbsent?: boolean;
  halfDay?: { lateAfterMinutes: number | null; earlyAfterMinutes: number | null };
}) {
  const [bs, be] = opts.brk ?? [null, null];
  const shift: DayShiftBounds = {
    startMs: at(...opts.start),
    endMs: at(...opts.end),
    breakStartMs: bs ? at(...bs) : null,
    breakEndMs: be ? at(...be) : null,
    graceLateMinutes: opts.grace ?? 0,
    graceEarlyMinutes: opts.grace ?? 0,
  };
  const punches: Punch[] = opts.sessions.flatMap(([a, b], i) => [
    { id: `i${i}`, kind: 'IN' as const, at: iso(at(...a)) },
    { id: `o${i}`, kind: 'OUT' as const, at: iso(at(...b)) },
  ]);
  const calc = calculateAttendance(punches, {
    start: iso(shift.startMs),
    end: iso(shift.endMs),
    breakStart: bs ? iso(at(...bs)) : null,
    breakEnd: be ? iso(at(...be)) : null,
    breakMinutes: bs && be ? (at(...be) - at(...bs)) / 60000 : 0,
    graceLateMinutes: opts.grace ?? 0,
    graceEarlyMinutes: opts.grace ?? 0,
  });
  return resolveDayOutcome({
    off: false,
    holiday: false,
    holidayPaid: false,
    shift,
    scheduledMinutes: calc.scheduledMinutes,
    workedMinutes: calc.workedMinutes,
    lateMinutes: calc.lateMinutes,
    earlyMinutes: calc.earlyMinutes,
    firstInMs: calc.firstIn ? Date.parse(calc.firstIn) : null,
    lastOutMs: calc.lastOut ? Date.parse(calc.lastOut) : null,
    anomalies: calc.anomalies,
    leaves: [],
    trips: [],
    absences: opts.absences ?? [],
    sessions: calc.sessions.map((s) => ({ startMs: Date.parse(s.start), endMs: Date.parse(s.end) })),
    evaluateAbsent: opts.evaluateAbsent,
    halfDay: opts.halfDay,
  });
}

describe('vắng không phép ngoài trễ / sớm: khoảng trống giữa ca và ngày vắng cả ca', () => {
  const morning = { start: [7, 30] as [number, number], end: [11, 30] as [number, number] };

  it('chấm nhiều lần ra / vào, không có đơn: khoảng trống giữa ca là vắng không phép (không phải trễ hay sớm)', () => {
    const r = dayOf({ ...morning, sessions: [[[7, 30], [9, 0]], [[10, 0], [11, 30]]] });
    expect(r).toMatchObject({ gapMinutes: 60, lateMinutes: 0, earlyMinutes: 0, absentMinutes: 0, workedMinutes: 180 });
  });

  it('có đơn vắng mặt phủ đúng khoảng trống thì không còn vắng không phép', () => {
    const r = dayOf({
      ...morning,
      sessions: [[[7, 30], [9, 0]], [[10, 0], [11, 30]]],
      absences: [absence([9, 0], [10, 0], { paid: false })],
    });
    expect(r.gapMinutes).toBe(0);
    expect(r.absence?.unpaidMinutes).toBe(60);
  });

  it('khoảng trống trùng giờ nghỉ giữa ca không tính', () => {
    const r = dayOf({
      start: [8, 0],
      end: [17, 0],
      brk: [[12, 0], [13, 0]],
      sessions: [[[8, 0], [12, 0]], [[13, 0], [17, 0]]],
    });
    expect(r.gapMinutes).toBe(0);
  });

  it('ngày có ca, không chấm công, không đơn: vắng không phép cả ca (1 ngày)', () => {
    const r = dayOf({ ...morning, sessions: [] });
    expect(r).toMatchObject({ absentMinutes: 240, absentDays: 1, gapMinutes: 0, paidMinutes: 0 });
  });

  it('ngày chưa kết thúc (evaluateAbsent = false) hoặc đã có đơn vắng cả ca thì không kết luận vắng', () => {
    expect(dayOf({ ...morning, sessions: [], evaluateAbsent: false })).toMatchObject({ absentMinutes: 0, absentDays: 0 });
    expect(dayOf({ ...morning, sessions: [], absences: [absence([7, 30], [11, 30], { paid: true })] })).toMatchObject({ absentMinutes: 0 });
  });

  it('có đơn vắng nửa ca và không chấm công: nửa ca còn lại là vắng không phép (0,5 ngày)', () => {
    const r = dayOf({ ...morning, sessions: [], absences: [absence([7, 30], [9, 30], { paid: true })] });
    expect(r).toMatchObject({ absentMinutes: 120, absentDays: 0.5 });
  });

  it('ngày bình thường không có số liệu vắng không phép mới (hồi quy)', () => {
    expect(dayOf({ ...morning, sessions: [[[7, 30], [11, 30]]] })).toMatchObject({ gapMinutes: 0, absentMinutes: 0, absentDays: 0 });
  });
});

describe('ca qua nửa đêm (22:00-06:00, nghỉ 01:00-02:00): mốc tuyệt đối, ngày công là ngày bắt đầu ca', () => {
  const night = { start: [22, 0] as [number, number], end: [30, 0] as [number, number], brk: [[25, 0], [26, 0]] as [[number, number], [number, number]] };

  it('đơn vắng 22:00-23:00: vào 23:05 trễ 5 phút tính từ giờ kết thúc đơn; giờ làm trừ đoạn vắng và giờ nghỉ', () => {
    const r = dayOf({ ...night, sessions: [[[23, 5], [30, 0]]], absences: [absence([22, 0], [23, 0], { paid: false })] });
    expect(r.lateMinutes).toBe(5);
    expect(r.absence).toEqual({ workMinutes: 0, paidMinutes: 0, unpaidMinutes: 60, authorizedMinutes: 60 });
    // 23:05 -> 06:00 là 415 phút, trừ 60 phút nghỉ giữa ca.
    expect(r.workedMinutes).toBe(355);
  });

  it('không có đơn: trễ 65 phút như cách tính cũ', () => {
    expect(dayOf({ ...night, sessions: [[[23, 5], [30, 0]]] }).lateMinutes).toBe(65);
  });

  it('đơn vắng qua nửa đêm 23:30-00:30 tính đủ 60 phút; đơn không phủ liền từ đầu ca nên trễ vẫn tính từ giờ bắt đầu ca', () => {
    const r = dayOf({ ...night, sessions: [[[24, 31], [30, 0]]], absences: [absence([23, 30], [24, 30], { paid: true })] });
    expect(r.absence).toEqual({ workMinutes: 0, paidMinutes: 60, unpaidMinutes: 0, authorizedMinutes: 60 });
    expect(r.lateMinutes).toBe(151);
  });

  it('đơn vắng phủ đầu ca tới 00:30 và vào 00:31: trễ 1 phút', () => {
    const r = dayOf({ ...night, sessions: [[[24, 31], [30, 0]]], absences: [absence([22, 0], [24, 30], { paid: false })] });
    expect(r.lateMinutes).toBe(1);
  });

  it('đơn vắng cuối ca 05:00-06:00 (ngày sau): về 04:55 là sớm 5 phút', () => {
    const r = dayOf({ ...night, sessions: [[[22, 0], [28, 55]]], absences: [absence([29, 0], [30, 0], { paid: false })] });
    expect(r.earlyMinutes).toBe(5);
  });

  it('đơn vắng đè lên giờ nghỉ giữa ca chỉ tính phần ngoài giờ nghỉ', () => {
    const r = dayOf({ ...night, sessions: [[[22, 0], [30, 0]]], absences: [absence([24, 30], [25, 30], { paid: false })] });
    expect(r.absence?.unpaidMinutes).toBe(30);
  });

  it('khoảng trống giữa ca đêm và ngày vắng cả ca đêm', () => {
    expect(dayOf({ ...night, sessions: [[[22, 0], [24, 0]], [[27, 0], [30, 0]]] }).gapMinutes).toBe(120);
    expect(dayOf({ ...night, sessions: [] })).toMatchObject({ absentMinutes: 420, absentDays: 1 });
  });
});

describe('gợi ý khoảng vắng cần tạo đơn', () => {
  const morning = { start: [7, 30] as [number, number], end: [11, 30] as [number, number] };
  const ranges = (r: ReturnType<typeof dayOf>) =>
    r.suggestedAbsences.map((s) => [s.kind, new Date(s.startMs).toISOString().slice(11, 16), new Date(s.endMs).toISOString().slice(11, 16)]);

  it('đi trễ: từ giờ bắt đầu ca tới giờ chấm vào; về sớm: từ giờ ra tới hết ca', () => {
    expect(ranges(dayOf({ ...morning, sessions: [[[8, 30], [10, 30]]] }))).toEqual([
      ['LATE', '00:30', '01:30'],
      ['EARLY', '03:30', '04:30'],
    ]);
  });
  it('khoảng trống giữa ca và cả ca không chấm công', () => {
    expect(ranges(dayOf({ ...morning, sessions: [[[7, 30], [9, 0]], [[10, 0], [11, 30]]] }))).toEqual([['GAP', '02:00', '03:00']]);
    expect(ranges(dayOf({ ...morning, sessions: [] }))).toEqual([['ABSENT', '00:30', '04:30']]);
  });
  it('trong ân hạn, đã có đơn phủ hoặc ngày chưa kết thúc: không gợi ý', () => {
    expect(dayOf({ ...morning, grace: 5, sessions: [[[7, 33], [11, 30]]] }).suggestedAbsences).toEqual([]);
    expect(dayOf({ ...morning, sessions: [[[8, 30], [11, 30]]], absences: [absence([7, 30], [8, 30], { paid: false })] }).suggestedAbsences).toEqual([]);
    expect(dayOf({ ...morning, sessions: [], evaluateAbsent: false }).suggestedAbsences).toEqual([]);
  });
  it('giờ nghỉ giữa ca không được gợi ý', () => {
    const r = dayOf({ start: [8, 0], end: [17, 0], brk: [[12, 0], [13, 0]], sessions: [[[8, 0], [11, 0]], [[14, 0], [17, 0]]] });
    expect(ranges(r)).toEqual([['GAP', '04:00', '05:00'], ['GAP', '06:00', '07:00']]);
  });
});

describe('đi trễ / về sớm quá N phút tính vắng nửa ca không phép (cấu hình, mặc định tắt)', () => {
  const lunch = { start: [8, 0] as [number, number], end: [17, 0] as [number, number], brk: [[12, 0], [13, 0]] as [[number, number], [number, number]] };
  const on = { lateAfterMinutes: 30, earlyAfterMinutes: 60 };

  it('tắt (không cấu hình hoặc null): kết quả như cũ', () => {
    const base = dayOf({ ...lunch, sessions: [[[8, 45], [17, 0]]] });
    expect(base.halfDay).toBeNull();
    expect(base).toMatchObject({ lateMinutes: 45, workedMinutes: 435, paidMinutes: 435 });
    expect(dayOf({ ...lunch, sessions: [[[8, 45], [17, 0]]], halfDay: { lateAfterMinutes: null, earlyAfterMinutes: null } }).paidMinutes).toBe(435);
  });

  it('đi trễ quá ngưỡng: nửa ca đầu (trước giờ nghỉ) là vắng không phép, phần chấm công trong nửa ca không được trả lương', () => {
    const r = dayOf({ ...lunch, sessions: [[[8, 45], [17, 0]]], halfDay: on });
    expect(r.halfDay).toEqual({ late: true, early: false, extraMinutes: 195 });
    // Trễ 45 + 195 phút làm trong nửa ca = đủ 240 phút nửa ca đầu; trả lương còn nửa ca sau.
    expect(r.lateMinutes + (r.halfDay?.extraMinutes ?? 0)).toBe(240);
    expect(r.paidMinutes).toBe(240);
    expect(r.workdayUnits).toBe(0.5);
  });

  it('đúng bằng ngưỡng thì chưa tính (phải quá N phút)', () => {
    expect(dayOf({ ...lunch, sessions: [[[8, 30], [17, 0]]], halfDay: on }).halfDay).toBeNull();
  });

  it('về sớm quá ngưỡng: nửa ca sau (sau giờ nghỉ)', () => {
    const r = dayOf({ ...lunch, sessions: [[[8, 0], [15, 0]]], halfDay: on });
    expect(r.halfDay).toEqual({ late: false, early: true, extraMinutes: 120 });
    expect(r.earlyMinutes + 120).toBe(240);
    expect(r.paidMinutes).toBe(240);
  });

  it('đã có đơn vắng mặt phủ đầu ca: chỉ xét phần trễ còn lại sau đơn và chỉ trừ phần chấm công chưa được đơn phủ', () => {
    const r = dayOf({
      ...lunch,
      sessions: [[[9, 15], [17, 0]]],
      absences: [absence([8, 0], [8, 30], { paid: false })],
      halfDay: on,
    });
    expect(r.lateMinutes).toBe(45);
    expect(r.halfDay?.extraMinutes).toBe(165);
    expect(r.paidMinutes).toBe(240);
    // Đơn phủ làm trễ còn 25 phút (vào 08:55): chưa quá ngưỡng.
    const small = dayOf({ ...lunch, sessions: [[[8, 55], [17, 0]]], absences: [absence([8, 0], [8, 30], { paid: false })], halfDay: on });
    expect(small.lateMinutes).toBe(25);
    expect(small.halfDay).toBeNull();
  });

  it('ca không có giờ nghỉ: nửa ca là một nửa số phút ca', () => {
    const r = dayOf({ start: [7, 30], end: [11, 30], sessions: [[[9, 0], [11, 30]]], halfDay: { lateAfterMinutes: 60, earlyAfterMinutes: null } });
    // Nửa ca đầu 07:30-09:30; chấm công trong nửa ca đó là 09:00-09:30.
    expect(r.halfDay).toEqual({ late: true, early: false, extraMinutes: 30 });
    expect(r.paidMinutes).toBe(120);
  });

  it('cả trễ và sớm cùng vượt ngưỡng: hai nửa ca', () => {
    const r = dayOf({ ...lunch, sessions: [[[9, 0], [14, 0]]], halfDay: { lateAfterMinutes: 30, earlyAfterMinutes: 30 } });
    expect(r.halfDay).toMatchObject({ late: true, early: true });
    expect(r.paidMinutes).toBe(0);
  });
});
