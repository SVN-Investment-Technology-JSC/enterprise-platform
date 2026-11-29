import { formatDate } from '@enterprise-platform/shared-ui';
import { DEFAULT_FREQUENCY_OPTIONS, firstDueOnOrAfter, upcomingDueDates, type IntervalUnit } from '../schedule-rules';

/**
 * "Ngày đến hạn đầu tiên" của một chu kỳ trên Ma trận bảo trì, nói bằng lời người dùng hiểu.
 *
 * Máy chủ (`saveMatrix` → `createSchedule`) đặt ngày này làm hạn của lịch mới:
 *  - ngày bắt đầu từ hôm nay trở đi: scheduler sinh phiếu đầu tiên khi ngày đó tới (hôm nay thì sinh ngay sau khi lưu);
 *  - ngày bắt đầu đã qua: máy chủ dời tới mốc chu kỳ đầu tiên không sớm hơn hôm nay, các kỳ đã qua được bỏ qua và
 *    KHÔNG sinh phiếu bù;
 *  - sau đó cộng một chu kỳ: tuần = +7 ngày (không theo tuần lịch bắt đầu thứ Hai); tháng, quý, năm giữ NGÀY NEO là
 *    ngày trong tháng của ngày bắt đầu, tháng ngắn hơn lấy ngày cuối tháng rồi tháng sau trở lại ngày neo.
 * Ô đã có lịch đang chạy thì hạn thuộc về lịch đó, máy chủ bỏ qua ngày người dùng chọn.
 */

export interface CycleSpec {
  readonly unit: IntervalUnit;
  readonly count: number;
}

/** Tần suất trên ma trận: mã, nhãn và (nếu biết) chu kỳ lặp. */
export interface CycleSource {
  readonly id: string;
  readonly label: string;
  readonly intervalUnit?: IntervalUnit;
  readonly intervalCount?: number;
}

/**
 * Chu kỳ của một tần suất: lấy từ danh mục cấu hình; thiếu thì theo năm tần suất dựng sẵn cùng mã, và cuối cùng là
 * một tháng (đúng cách máy chủ lùi khi gặp mã lạ).
 */
export function cycleOf(source: Pick<CycleSource, 'id' | 'intervalUnit' | 'intervalCount'>): CycleSpec {
  if (source.intervalUnit && source.intervalCount && source.intervalCount > 0) {
    return { unit: source.intervalUnit, count: source.intervalCount };
  }
  const builtin = DEFAULT_FREQUENCY_OPTIONS.find((option) => option.code === source.id);
  return builtin ? { unit: builtin.intervalUnit, count: builtin.intervalCount } : { unit: 'month', count: 1 };
}

const WEEKDAY = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'] as const;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const parse = (iso: string): Date | undefined => {
  if (!ISO_DAY.test(iso)) return undefined;
  const date = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? undefined : date;
};
const toISO = (date: Date) => date.toISOString().slice(0, 10);

/** Thứ trong tuần của một ngày `YYYY-MM-DD` ("Thứ Sáu", "Chủ nhật"); rỗng khi ngày không hợp lệ. */
export function weekdayName(iso: string): string {
  const date = parse(iso);
  return date ? WEEKDAY[date.getUTCDay()] : '';
}

/** Ngày kế tiếp là thứ Hai, tính từ NGÀY SAU hôm nay (nếu hôm nay là thứ Hai thì lấy thứ Hai tuần sau). */
export function nextMonday(todayISO: string): string {
  const date = parse(todayISO) ?? new Date();
  const ahead = ((8 - date.getUTCDay()) % 7) || 7;
  date.setUTCDate(date.getUTCDate() + ahead);
  return toISO(date);
}

/** Ngày mùng 1 của tháng sau. */
export function firstOfNextMonth(todayISO: string): string {
  const date = parse(todayISO) ?? new Date();
  return toISO(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)));
}

export interface QuickStartDate {
  readonly id: 'today' | 'monday' | 'month';
  readonly label: string;
  /** `YYYY-MM-DD`. */
  readonly value: string;
}

/** Ba ngày chọn nhanh, tính theo hôm nay (giờ máy). */
export function quickStartDates(todayISO: string): readonly QuickStartDate[] {
  return [
    { id: 'today', label: 'Hôm nay', value: todayISO },
    { id: 'monday', label: 'Thứ Hai tuần sau', value: nextMonday(todayISO) },
    { id: 'month', label: 'Ngày 1 tháng sau', value: firstOfNextMonth(todayISO) },
  ];
}

/** `dd/MM` khi cùng năm với ngày tham chiếu, ngược lại đủ `dd/MM/yyyy`. */
function shortDay(iso: string, referenceYear: string): string {
  const full = formatDate(iso);
  return iso.startsWith(referenceYear) ? full.slice(0, 5) : full;
}

/**
 * Câu mở đầu: ngày đó là thứ mấy và khi nào phiếu đầu tiên được tạo. Rỗng khi ngày không hợp lệ.
 * Ngày đã qua thì nói mốc đầu tiên từ hôm nay (cần `cycle`), các kỳ đã qua được bỏ qua.
 */
export function describeFirstDue(startISO: string, todayISO: string, cycle?: CycleSpec): string {
  if (!parse(startISO)) return '';
  if (startISO < todayISO) {
    const first = cycle ? firstDueOnOrAfter(startISO, cycle.unit, cycle.count, todayISO) : undefined;
    if (!first) return 'Ngày đã qua: các kỳ đã qua sẽ được bỏ qua, không tạo phiếu bù';
    return `Phiếu đầu tiên: ${weekdayName(first)} ${formatDate(first)} (các kỳ đã qua được bỏ qua)`;
  }
  const head = `Phiếu đầu tiên: ${weekdayName(startISO)} ${formatDate(startISO)}`;
  if (startISO === todayISO) return `${head} (hôm nay, tạo ngay sau khi lưu)`;
  return `${head} (tạo khi tới ngày)`;
}

export interface CycleDescription {
  /** Một dòng ngắn dưới ô chọn ngày: "Thứ Sáu hằng tuần", "Ngày 4 hằng tháng". */
  readonly brief: string;
  /** Câu đầy đủ: "Sau đó mỗi tuần vào Thứ Sáu: 11/12, 18/12, 25/12…". */
  readonly repeat: string;
  /** Điều người dùng nên biết trước khi lưu (ngày quá khứ, ngày 29 đến 31...): `short` cho ô hẹp, `long` cho hộp thoại. */
  readonly warnings: readonly { readonly short: string; readonly long: string; /** `info`: lời trấn an (không phải việc cần sửa). */ readonly tone?: 'info' }[];
}

function nth(count: number, unit: string): string {
  return count === 1 ? `mỗi ${unit}` : `cứ ${count} ${unit} một lần`;
}

/** Chu kỳ lặp kể từ ngày đến hạn đầu tiên, nói bằng lời và cảnh báo điểm dễ nhầm. `undefined` khi ngày không hợp lệ. */
export function describeRepeat(startISO: string, cycle: CycleSpec, todayISO: string): CycleDescription | undefined {
  const start = parse(startISO);
  if (!start) return undefined;
  const { unit, count } = cycle;
  const anchor = start.getUTCDate();
  // Ngày đã qua: máy chủ bỏ các kỳ đã qua, danh sách kể từ mốc đầu tiên không sớm hơn hôm nay (vẫn theo ngày neo gốc).
  const first = (startISO < todayISO ? firstDueOnOrAfter(startISO, unit, count, todayISO, anchor) : undefined) ?? startISO;
  const dates = upcomingDueDates(first, unit, count, 4, anchor);
  const year = first.slice(0, 4);
  const later = dates.slice(1).map((iso) => shortDay(iso, year));
  const list = `${later.join(', ')}…`;
  const weekday = weekdayName(startISO);
  const dayOfMonth = start.getUTCDate();
  const warnings: { short: string; long: string; tone?: 'info' }[] = [];

  let brief: string;
  let repeat: string;
  if (unit === 'day') {
    brief = count === 1 ? 'Hằng ngày' : `Cứ ${count} ngày một lần`;
    repeat = `Sau đó ${nth(count, 'ngày')}: ${list}`;
  } else if (unit === 'week') {
    brief = count === 1 ? `${weekday} hằng tuần` : `${weekday}, cứ ${count} tuần một lần`;
    repeat = `Sau đó ${nth(count, 'tuần')} vào ${weekday}: ${list}`;
  } else if (unit === 'month') {
    brief = count === 1 ? `Ngày ${dayOfMonth} hằng tháng` : `Ngày ${dayOfMonth}, cứ ${count} tháng một lần`;
    repeat = `Sau đó ${count === 1 ? `vào ngày ${dayOfMonth} hằng tháng` : `ngày ${dayOfMonth}, ${nth(count, 'tháng')}`}: ${list}`;
    if (dayOfMonth >= 29) {
      const text = `Tháng nào ngắn hơn sẽ lấy ngày cuối tháng, tháng sau trở lại ngày ${dayOfMonth}.`;
      warnings.push({ short: text, long: `Ngày ${dayOfMonth} không có ở mọi tháng. ${text} Lịch không bị lệch.`, tone: 'info' });
    }
  } else {
    const day = formatDate(startISO).slice(0, 5);
    brief = count === 1 ? `Ngày ${day} hằng năm` : `Ngày ${day}, cứ ${count} năm một lần`;
    repeat = `Sau đó ${nth(count, 'năm')} vào ngày ${day}: ${list}`;
    if (day === '29/02') {
      const text = 'Ngày 29/02 chỉ có ở năm nhuận: năm thường sẽ lấy 28/02, năm nhuận trở lại 29/02.';
      warnings.push({ short: text, long: text, tone: 'info' });
    }
  }

  if (startISO < todayISO) {
    const dayText = `${weekdayName(first)} ${formatDate(first)}`;
    warnings.push({
      short: `Ngày đã qua: các kỳ đã qua sẽ được bỏ qua, phiếu đầu tiên vào ${dayText}.`,
      long: `Ngày này đã qua nên các kỳ đã qua sẽ được bỏ qua (không tạo phiếu bù). Phiếu đầu tiên vào ${dayText}.`,
    });
  }
  return { brief, repeat, warnings };
}
