/**
 * Hàm thuần cho "Chỉnh sửa" (người duyệt) và "Bổ sung và gửi lại" (người nộp) một đơn đang chờ: loại đơn sửa được, giá trị
 * ban đầu của biểu mẫu từ dữ liệu đơn, và nội dung gửi lên (chỉ trường đã đổi). Máy chủ kiểm tra lại bằng đúng quy tắc
 * khi tạo đơn; ở đây chỉ chặn các lỗi nhập hiển nhiên.
 */

export type RevisionKind = 'correction' | 'ot' | 'business_trip' | 'leave' | 'shift_change';

const KIND_OF: Record<string, RevisionKind> = {
  correction: 'correction',
  attendance: 'correction',
  ot: 'ot',
  business_trip: 'business_trip',
  leave: 'leave',
  shift_change: 'shift_change',
};

/** Loại đơn sửa được (nhận cả khoá màn duyệt chữ hoa như ATTENDANCE, OT); null với tạm ứng, đính chính hồ sơ, đơn tuỳ chỉnh. */
export function revisionKindOf(kind: string | null | undefined): RevisionKind | null {
  return KIND_OF[String(kind ?? '').toLowerCase()] ?? null;
}

/** Vì sao loại đơn chưa sửa trực tiếp được (hiện cho người duyệt / người nộp). */
export function notRevisableNote(kind: string | null | undefined): string {
  switch (String(kind ?? '').toLowerCase()) {
    case 'advance':
      return 'Đơn tạm ứng lương không sửa nội dung: người duyệt duyệt số tiền thấp hơn khi phê duyệt.';
    case 'profile':
    case 'profile_correction':
      return 'Đơn đính chính hồ sơ là thông tin cá nhân do nhân viên tự khai báo nên người duyệt không sửa thay.';
    default:
      return 'Loại đơn này có biểu mẫu riêng nên chưa sửa trực tiếp được; hãy từ chối đơn để người nộp bổ sung.';
  }
}

/** Sáng hôm sau của ca làm thêm qua đêm: NONE làm việc bình thường, HALF nghỉ nửa ngày, FULL nghỉ cả ngày. */
export type RevisionNextDayRest = 'NONE' | 'HALF' | 'FULL';

const NEXT_DAY_REST_VALUES: readonly RevisionNextDayRest[] = ['NONE', 'HALF', 'FULL'];

/** Một khoảng của đơn làm thêm nhiều khoảng; `id` là id dòng đơn của khoảng. */
export interface RevisionRangeForm {
  id: string;
  fromAt: string;
  toAt: string;
  nextDayRest: RevisionNextDayRest;
}

export interface RevisionForm {
  /** Nghỉ phép, làm thêm giờ, công tác: YYYY-MM-DDTHH:mm (giờ địa phương). */
  fromAt: string;
  toAt: string;
  /** Đổi ca: khoảng ngày. */
  fromDate: string;
  toDate: string;
  /** Giải trình công: ngày công (không đổi), loại mốc và giờ HH:mm. */
  punchDate: string;
  punchKind: 'IN' | 'OUT';
  punchTime: string;
  reasonId: string;
  description: string;
  destination: string;
  leaveTypeId: string;
  requestedShiftId: string;
  /** Làm thêm giờ một khoảng: ngày hôm sau (chưa khai báo tính là làm việc bình thường). */
  nextDayRest: RevisionNextDayRest;
  /** Làm thêm giờ nhiều khoảng: từng khoảng theo thứ tự thời gian (thời gian và ngày hôm sau sửa riêng). Rỗng với đơn khác. */
  ranges: RevisionRangeForm[];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Mốc thời gian (ISO hoặc chuỗi ngày giờ) thành YYYY-MM-DDTHH:mm theo giờ của trình duyệt; rỗng nếu không đọc được. */
export function localDateTimeOf(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const str = (raw: Record<string, unknown>, key: string): string => {
  const value = raw[key];
  return value === undefined || value === null ? '' : String(value);
};
const day = (raw: Record<string, unknown>, key: string): string => str(raw, key).slice(0, 10);

/** Mốc giờ giải trình hiện có: theo mốc, hoặc đơn cũ chỉ có giờ vào / giờ ra. */
function currentPunch(raw: Record<string, unknown>): { kind: 'IN' | 'OUT'; at: string } | null {
  const punches = Array.isArray(raw.correctedPunches) ? (raw.correctedPunches as { kind: 'IN' | 'OUT'; at: string }[]) : [];
  if (punches.length) return punches[0];
  if (raw.newCheckOutAt && !raw.newCheckInAt) return { kind: 'OUT', at: String(raw.newCheckOutAt) };
  if (raw.newCheckInAt) return { kind: 'IN', at: String(raw.newCheckInAt) };
  return null;
}

const restOf = (value: unknown): RevisionNextDayRest =>
  NEXT_DAY_REST_VALUES.includes(value as RevisionNextDayRest) ? (value as RevisionNextDayRest) : 'NONE';

/**
 * Mốc từ / đến của một dòng đơn OT: theo mốc tuyệt đối; đơn cũ chỉ có ngày và giờ thì dựng từ ngày làm và giờ bắt đầu / kết thúc
 * (kết thúc không sau bắt đầu nghĩa là sang ngày hôm sau).
 */
function otWindowOf(raw: Record<string, unknown>): { fromAt: string; toAt: string } {
  const fromAt = localDateTimeOf(raw.fromAt);
  if (fromAt) return { fromAt, toAt: localDateTimeOf(raw.toAt) };
  if (!raw.workDate || !raw.startTime) return { fromAt: '', toAt: '' };
  const date = day(raw, 'workDate');
  const start = str(raw, 'startTime').slice(0, 5);
  const end = str(raw, 'endTime').slice(0, 5);
  const next = new Date(`${date}T00:00:00Z`);
  if (end <= start) next.setUTCDate(next.getUTCDate() + 1);
  return { fromAt: `${date}T${start}`, toAt: `${next.toISOString().slice(0, 10)}T${end}` };
}

/** Các khoảng của đơn làm thêm nhiều khoảng (chỉ khoảng chính có `groupRanges`); đơn một khoảng trả rỗng. */
function otRangesOf(raw: Record<string, unknown>): RevisionRangeForm[] {
  const list = Array.isArray(raw.groupRanges) ? (raw.groupRanges as Record<string, unknown>[]) : [];
  if (list.length < 2) return [];
  return list.map((g) => ({ id: str(g, 'id'), ...otWindowOf(g), nextDayRest: restOf(g.nextDayRest) }));
}

/** Giá trị ban đầu của biểu mẫu sửa từ dữ liệu đơn (danh sách đơn của API). */
export function initialRevisionForm(kind: RevisionKind, raw: Record<string, unknown>): RevisionForm {
  const punch = kind === 'correction' ? currentPunch(raw) : null;
  const punchLocal = punch ? localDateTimeOf(punch.at) : '';
  // Đơn OT cũ không có mốc tuyệt đối: dựng từ ngày làm và giờ bắt đầu / kết thúc (qua nửa đêm thì sang ngày hôm sau).
  let fromAt = localDateTimeOf(raw.fromAt);
  let toAt = localDateTimeOf(raw.toAt);
  if (!fromAt && kind === 'ot') ({ fromAt, toAt } = otWindowOf(raw));
  if (!fromAt && (kind === 'leave' || kind === 'business_trip') && raw.fromDate) {
    fromAt = `${day(raw, 'fromDate')}T08:00`;
    toAt = `${day(raw, 'toDate') || day(raw, 'fromDate')}T17:00`;
  }
  return {
    fromAt,
    toAt,
    fromDate: day(raw, 'fromDate'),
    toDate: day(raw, 'toDate'),
    punchDate: day(raw, 'requestDate') || punchLocal.slice(0, 10),
    punchKind: punch?.kind ?? 'OUT',
    punchTime: punchLocal.slice(11, 16),
    reasonId: kind === 'leave' ? '' : str(raw, 'reasonId'),
    description: str(raw, 'description'),
    destination: str(raw, 'destination'),
    leaveTypeId: str(raw, 'leaveTypeId'),
    requestedShiftId: str(raw, 'requestedShiftId'),
    nextDayRest: kind === 'ot' ? restOf(raw.nextDayRest) : 'NONE',
    ranges: kind === 'ot' ? otRangesOf(raw) : [],
  };
}

/** Giờ địa phương của trình duyệt thành ISO (như biểu mẫu tạo đơn giải trình). */
function punchIso(date: string, time: string): string {
  const at = new Date(`${date}T${time}`);
  if (!date || !/^\d{2}:\d{2}$/.test(time) || Number.isNaN(at.getTime())) throw new Error('Nhập giờ vào / ra đề nghị (HH:mm).');
  return at.toISOString();
}

/**
 * Nội dung gửi lên: chỉ các trường đã đổi so với giá trị ban đầu (máy chủ giữ nguyên trường không gửi). Ném lỗi tiếng Việt
 * khi nhập thiếu hiển nhiên. Trả về đối tượng rỗng khi không đổi gì.
 */
export function revisionPayload(
  kind: RevisionKind,
  initial: RevisionForm,
  form: RevisionForm,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (kind === 'correction') {
    if (form.punchKind !== initial.punchKind || form.punchTime !== initial.punchTime)
      out.punches = [{ kind: form.punchKind, at: punchIso(form.punchDate, form.punchTime) }];
  }
  if (kind === 'ot' && initial.ranges.length) {
    // Đơn nhiều khoảng: thời gian và ngày hôm sau gửi theo từng khoảng, chỉ khoảng nào đã đổi.
    const ranges: Record<string, unknown>[] = [];
    form.ranges.forEach((range, index) => {
      const before = initial.ranges.find((r) => r.id === range.id);
      if (!before) return;
      const entry: Record<string, unknown> = { id: range.id };
      if (range.fromAt !== before.fromAt || range.toAt !== before.toAt) {
        if (!range.fromAt || !range.toAt) throw new Error(`Khoảng ${index + 1}: nhập đủ từ ngày giờ và đến ngày giờ.`);
        if (range.toAt <= range.fromAt) throw new Error(`Khoảng ${index + 1}: đến ngày giờ phải sau từ ngày giờ.`);
        entry.fromAt = range.fromAt;
        entry.toAt = range.toAt;
      }
      if (range.nextDayRest !== before.nextDayRest) entry.nextDayRest = range.nextDayRest;
      if (Object.keys(entry).length > 1) ranges.push(entry);
    });
    if (ranges.length) out.ranges = ranges;
  } else if (kind === 'ot' || kind === 'business_trip' || kind === 'leave') {
    if (form.fromAt !== initial.fromAt || form.toAt !== initial.toAt) {
      if (!form.fromAt || !form.toAt) throw new Error('Nhập đủ từ ngày giờ và đến ngày giờ.');
      if (form.toAt <= form.fromAt) throw new Error('Đến ngày giờ phải sau từ ngày giờ.');
      out.fromAt = form.fromAt;
      out.toAt = form.toAt;
    }
  }
  if (kind === 'ot' && !initial.ranges.length && form.nextDayRest !== initial.nextDayRest) out.nextDayRest = form.nextDayRest;
  if (kind === 'shift_change') {
    if (form.fromDate !== initial.fromDate || form.toDate !== initial.toDate) {
      if (!form.fromDate || !form.toDate) throw new Error('Nhập đủ từ ngày và đến ngày.');
      if (form.toDate < form.fromDate) throw new Error('Đến ngày phải từ ngày bắt đầu trở đi.');
      out.fromDate = form.fromDate;
      out.toDate = form.toDate;
    }
    if (form.requestedShiftId !== initial.requestedShiftId) out.requestedShiftId = form.requestedShiftId;
  }
  if (kind === 'business_trip' && form.destination.trim() !== initial.destination.trim()) {
    if (!form.destination.trim()) throw new Error('Nhập nơi công tác.');
    out.destination = form.destination.trim();
  }
  if (kind === 'leave' && form.leaveTypeId !== initial.leaveTypeId) out.leaveTypeId = form.leaveTypeId;
  if (kind !== 'leave' && form.reasonId !== initial.reasonId) out.reasonId = form.reasonId;
  if (form.description.trim() !== initial.description.trim()) out.description = form.description.trim();
  return out;
}
