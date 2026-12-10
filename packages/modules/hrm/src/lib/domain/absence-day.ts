/**
 * Vắng mặt một khoảng giờ TRONG ca (đơn vắng mặt đã duyệt): quy tắc thuần, không đọc DB.
 *
 * Mỗi đoạn vắng có hai cờ lấy từ lý do của đơn:
 *  - `countsAsWork` (tính công): đoạn vẫn được tính là đã làm việc (ví dụ đi việc công ty) nên cộng vào phút làm việc và phút trả lương;
 *  - `paid` (có lương): đoạn không tính công nhưng vẫn được trả lương (vắng có phép hưởng lương). `countsAsWork` luôn kéo theo có lương.
 * Ba nhóm: tính công (có lương), không tính công + có lương, không tính công + không lương.
 *
 * Mọi số phút là phút làm việc trong ca (đã trừ giờ nghỉ trưa), chỉ phần giao với ca mới tính.
 */

/** Khoảng [startMs, endMs). */
export interface AbsenceInterval {
  startMs: number;
  endMs: number;
}

/** Phần của ca cần để đo phút làm việc. */
export interface AbsenceShiftSpan {
  startMs: number;
  endMs: number;
  breakStartMs: number | null;
  breakEndMs: number | null;
}

export interface DayAbsenceInput {
  interval: AbsenceInterval;
  /** Có lương. Đoạn tính công luôn có lương dù cờ này ghi gì. */
  paid: boolean;
  /** Tính công: đoạn vắng vẫn được tính là đã làm việc. */
  countsAsWork: boolean;
}

export interface AbsenceBreakdown {
  /** Tính công (có lương). */
  workMinutes: number;
  /** Không tính công, có lương. */
  paidMinutes: number;
  /** Không tính công, không lương. */
  unpaidMinutes: number;
  /** Tổng vắng có phép = ba nhóm trên. */
  authorizedMinutes: number;
}

const MINUTE = 60000;

export function mergeAbsenceIntervals(list: readonly AbsenceInterval[]): AbsenceInterval[] {
  const sorted = list
    .filter((i) => i.endMs > i.startMs)
    .map((i) => ({ ...i }))
    .sort((a, b) => a.startMs - b.startMs);
  const out: AbsenceInterval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.startMs <= last.endMs) last.endMs = Math.max(last.endMs, i.endMs);
    else out.push(i);
  }
  return out;
}

/** a trừ b (cả hai đã hợp, sắp theo đầu). */
function subtractIntervals(a: readonly AbsenceInterval[], b: readonly AbsenceInterval[]): AbsenceInterval[] {
  const out: AbsenceInterval[] = [];
  for (const i of a) {
    let cursor = i.startMs;
    for (const cut of b) {
      if (cut.endMs <= cursor) continue;
      if (cut.startMs >= i.endMs) break;
      if (cut.startMs > cursor) out.push({ startMs: cursor, endMs: cut.startMs });
      cursor = Math.max(cursor, cut.endMs);
      if (cursor >= i.endMs) break;
    }
    if (cursor < i.endMs) out.push({ startMs: cursor, endMs: i.endMs });
  }
  return out;
}

function clipTo(list: readonly AbsenceInterval[], startMs: number, endMs: number): AbsenceInterval[] {
  return list
    .map((i) => ({ startMs: Math.max(i.startMs, startMs), endMs: Math.min(i.endMs, endMs) }))
    .filter((i) => i.endMs > i.startMs);
}

/** Tổng phút làm việc (trong ca, đã trừ giờ nghỉ trưa) của các khoảng. */
export function shiftWorkMinutes(shift: AbsenceShiftSpan, list: readonly AbsenceInterval[]): number {
  let ms = 0;
  for (const i of clipTo(mergeAbsenceIntervals(list), shift.startMs, shift.endMs)) {
    ms += i.endMs - i.startMs;
    if (shift.breakStartMs != null && shift.breakEndMs != null)
      ms -= Math.max(0, Math.min(i.endMs, shift.breakEndMs) - Math.max(i.startMs, shift.breakStartMs));
  }
  return Math.max(0, Math.round(ms / MINUTE));
}

/**
 * Chia các đoạn vắng của ngày thành ba nhóm không chồng nhau, nhóm ưu tiên cao thắng khi các đoạn chồng giờ:
 * tính công, rồi không tính công + có lương, rồi không tính công + không lương.
 */
export function splitAbsences(
  shift: AbsenceShiftSpan,
  absences: readonly DayAbsenceInput[],
): { work: AbsenceInterval[]; paid: AbsenceInterval[]; unpaid: AbsenceInterval[]; breakdown: AbsenceBreakdown } {
  const inShift = (pick: (a: DayAbsenceInput) => boolean) =>
    clipTo(mergeAbsenceIntervals(absences.filter(pick).map((a) => a.interval)), shift.startMs, shift.endMs);
  const work = inShift((a) => a.countsAsWork);
  const paid = subtractIntervals(
    inShift((a) => !a.countsAsWork && a.paid),
    work,
  );
  const unpaid = subtractIntervals(
    inShift((a) => !a.countsAsWork && !a.paid),
    mergeAbsenceIntervals([...work, ...paid]),
  );
  const workMinutes = shiftWorkMinutes(shift, work);
  const paidMinutes = shiftWorkMinutes(shift, paid);
  const unpaidMinutes = shiftWorkMinutes(shift, unpaid);
  return {
    work,
    paid,
    unpaid,
    breakdown: { workMinutes, paidMinutes, unpaidMinutes, authorizedMinutes: workMinutes + paidMinutes + unpaidMinutes },
  };
}

/**
 * Khoảng trống giữa ca: phút ca nằm GIỮA lần chấm vào đầu tiên và lần chấm ra cuối cùng mà không có chấm công và cũng không
 * được nghỉ / công tác / vắng mặt phủ (nhân viên ra rồi vào lại không đơn). Phần trước lần vào đầu (đi trễ) và sau lần ra cuối
 * (về sớm) không tính ở đây; giờ nghỉ giữa ca không tính. Không có phiên chấm công thì 0.
 */
export function uncoveredGapMinutes(
  shift: AbsenceShiftSpan,
  sessions: readonly AbsenceInterval[],
  otherCovered: readonly AbsenceInterval[],
): number {
  const clipped = clipTo(mergeAbsenceIntervals(sessions), shift.startMs, shift.endMs);
  if (!clipped.length) return 0;
  const span = { startMs: clipped[0].startMs, endMs: clipped[clipped.length - 1].endMs };
  const covered = clipTo(mergeAbsenceIntervals([...clipped, ...otherCovered]), span.startMs, span.endMs);
  return Math.max(0, shiftWorkMinutes(shift, [span]) - shiftWorkMinutes(shift, covered));
}

/** Hai nửa ca: nửa đầu là phần ca trước giờ nghỉ giữa ca, nửa sau là phần sau giờ nghỉ; ca không có giờ nghỉ thì chia đôi theo thời gian. */
export function shiftHalves(shift: AbsenceShiftSpan): { first: AbsenceInterval; second: AbsenceInterval } {
  if (shift.breakStartMs != null && shift.breakEndMs != null && shift.breakEndMs > shift.breakStartMs)
    return {
      first: { startMs: shift.startMs, endMs: shift.breakStartMs },
      second: { startMs: shift.breakEndMs, endMs: shift.endMs },
    };
  const mid = shift.startMs + Math.floor((shift.endMs - shift.startMs) / 2);
  return { first: { startMs: shift.startMs, endMs: mid }, second: { startMs: mid, endMs: shift.endMs } };
}

/** Phút làm việc của `window` trong ca (đã trừ giờ nghỉ). */
export function windowWorkMinutes(shift: AbsenceShiftSpan, window: AbsenceInterval): number {
  return shiftWorkMinutes(shift, [window]);
}

/** Phút chấm công thật nằm trong `window` mà chưa được nghỉ / công tác / vắng mặt phủ (phần "làm" bị coi là vắng nửa ca). */
export function workedUncoveredMinutes(
  shift: AbsenceShiftSpan,
  sessions: readonly AbsenceInterval[],
  covered: readonly AbsenceInterval[],
  window: AbsenceInterval,
): number {
  const worked = clipTo(mergeAbsenceIntervals(sessions), window.startMs, window.endMs);
  const cover = clipTo(mergeAbsenceIntervals(covered), window.startMs, window.endMs);
  return shiftWorkMinutes(shift, subtractIntervals(worked, cover));
}

/**
 * Các khoảng giờ làm việc trong ca CHƯA được phủ (không chấm công, không nghỉ / công tác / vắng mặt): gợi ý tạo đơn vắng mặt.
 * Mỗi khoảng kèm loại: LATE (trước lần vào đầu tiên), EARLY (sau lần ra cuối cùng), GAP (giữa hai phiên chấm công), ABSENT (cả
 * ngày không chấm công). Giờ nghỉ giữa ca được cắt ra khỏi khoảng.
 */
export interface UncoveredRange extends AbsenceInterval {
  kind: 'LATE' | 'EARLY' | 'GAP' | 'ABSENT';
}

export function uncoveredRanges(
  shift: AbsenceShiftSpan,
  sessions: readonly AbsenceInterval[],
  otherCovered: readonly AbsenceInterval[],
): UncoveredRange[] {
  const work: AbsenceInterval[] =
    shift.breakStartMs != null && shift.breakEndMs != null
      ? subtractIntervals([{ startMs: shift.startMs, endMs: shift.endMs }], [{ startMs: shift.breakStartMs, endMs: shift.breakEndMs }])
      : [{ startMs: shift.startMs, endMs: shift.endMs }];
  const clipped = clipTo(mergeAbsenceIntervals(sessions), shift.startMs, shift.endMs);
  const covered = mergeAbsenceIntervals([...clipped, ...clipTo(mergeAbsenceIntervals(otherCovered), shift.startMs, shift.endMs)]);
  const open = subtractIntervals(work, covered);
  const firstStart = clipped.length ? clipped[0].startMs : null;
  const lastEnd = clipped.length ? clipped[clipped.length - 1].endMs : null;
  return open.map((i) => {
    const kind: UncoveredRange['kind'] =
      firstStart === null || lastEnd === null
        ? 'ABSENT'
        : i.endMs <= firstStart
          ? 'LATE'
          : i.startMs >= lastEnd
            ? 'EARLY'
            : 'GAP';
    return { ...i, kind };
  });
}

/**
 * Phút làm việc thực tế của ngày có đơn vắng mặt: giờ chấm công trong ca TRỪ mọi đoạn vắng, rồi cộng lại đoạn tính công.
 * `actualMinutes` là phần chấm công thật nằm ngoài các đoạn vắng; `workMinutes` là phần đoạn tính công cộng vào.
 */
export function workedWithAbsences(
  shift: AbsenceShiftSpan,
  sessions: readonly AbsenceInterval[],
  absences: readonly DayAbsenceInput[],
): { actualMinutes: number; workMinutes: number; minutes: number } {
  const split = splitAbsences(shift, absences);
  const all = mergeAbsenceIntervals([...split.work, ...split.paid, ...split.unpaid]);
  const base = clipTo(mergeAbsenceIntervals(sessions), shift.startMs, shift.endMs);
  const actualMinutes = shiftWorkMinutes(shift, subtractIntervals(base, all));
  const workMinutes = split.breakdown.workMinutes;
  return { actualMinutes, workMinutes, minutes: actualMinutes + workMinutes };
}
