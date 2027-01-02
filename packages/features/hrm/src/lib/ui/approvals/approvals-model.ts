/** Kiểu dữ liệu và hàm thuần cho màn Đơn từ cần xử lý: phân loại tab, chỉ số, nhãn, lọc, phân trang. */
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { isPendingStatus, type ApprovalSource } from '../../hrm-approval-kinds';
import { isMonthKey, monthRange } from '../../hrm-timesheet-format';
import { reasonCell, requestReasonView } from '../../request-reason-form';
import { procedureFieldsOf } from '../../procedure-progress-view';
import {
  approvalModeLabel,
  personNamesOf,
  type ApprovalModeView,
  type ApprovalSummaryView,
  type ApproverStatus,
  type ApproverView,
} from '../../approver-status-view';

export type Source = ApprovalSource;
export type Raw = {
  id: string;
  employeeId?: string;
  employee_id?: string;
  status: string;
  /** Lý do chọn từ danh mục (đơn cũ chưa có thì null); tách khỏi `description` (mô tả tự do). */
  reasonName?: string | null;
  description?: string | null;
  /** @deprecated Bí danh cũ của `description`; ứng lương và đính chính hồ sơ vẫn dùng làm lý do nhập tự do. */
  reason?: string;
  createdAt?: string;
  created_at?: string;
  fromDate?: string;
  toDate?: string;
  workDate?: string;
  requestDate?: string;
  duration?: number;
  plannedMinutes?: number;
  requestedAmount?: number;
  attachmentFileId?: string;
  changes?: Record<string, unknown>;
  [key: string]: unknown;
};
export type Link = {
  id: string;
  request_kind: string;
  request_id: string;
  instance_code: string;
  status: string;
  last_error: string;
  instance_id?: string;
  revision?: number;
};
export type Row = Raw & {
  key: string;
  /** Lý do hủy phê duyệt gần nhất (đơn đã duyệt bị hủy phê duyệt; nay chờ duyệt lại hoặc đã hủy hẳn). */
  reversalReason?: string;
  source: Source;
  employeeName: string;
  employeeCode: string;
  /** Phòng ban của người gửi (lấy từ danh bạ nhân viên) nếu có. */
  department: string;
  created: string;
  period: string;
  /** Tooltip của cột thời gian (đơn làm thêm nhiều khoảng liệt kê đủ các khoảng). */
  periodTitle?: string;
  /** Lý do hiển thị ("—" với đơn cũ chưa có lý do danh mục). */
  reasonLabel: string;
  /** Mô tả tự do hiển thị ("—" khi trống). */
  descriptionText: string;
  approvedByName?: string;
  link?: Link;
};

/** Ứng lương và đính chính hồ sơ không có danh mục lý do: nội dung nhập tự do chính là lý do. */
const FREE_TEXT_REASON_KINDS: readonly string[] = ['ADVANCE', 'PROFILE'];
export function reasonColumns(kind: string, raw: Raw) {
  if (FREE_TEXT_REASON_KINDS.includes(kind)) return { reasonLabel: reasonCell(raw.reason), descriptionText: '—' };
  const view = requestReasonView(raw);
  return { reasonLabel: view.reason, descriptionText: view.description };
}

/** Đơn làm thêm giờ có lý do không lương: không sinh công và tiền OT. */
export const isUnpaidOt = (r: Row) => r.source.kind === 'OT' && r.paid === false;

/** Tên loại đơn hiển thị: đơn của loại tự tạo dùng tên loại (`typeName`), các loại khác dùng nhãn nguồn. */
export const rowKindLabel = (r: { source: { kind: string; label: string }; typeName?: unknown }) =>
  r.source.kind === 'CUSTOM' && typeof r.typeName === 'string' && r.typeName ? r.typeName : r.source.label;

export const detailFields: Record<string, string> = {
  typeName: 'Loại đơn',
  durationMinutes: 'Thời lượng đăng ký',
  fields: 'Thông tin bổ sung',
  duration: 'Số lượng nghỉ',
  groupCount: 'Số khoản nghỉ',
  startTime: 'Bắt đầu',
  endTime: 'Kết thúc',
  plannedMinutes: 'Thời gian OT đăng ký',
  destination: 'Địa điểm công tác',
  daysCount: 'Số ngày công tác',
  workReference: 'Đầu việc liên kết',
  requestedAmount: 'Tạm ứng đề nghị',
  approvedAmount: 'Tạm ứng được duyệt',
  numberOfInstallments: 'Số kỳ thu hồi',
  currentShiftId: 'Mã ca hiện tại',
  requestedShiftId: 'Mã ca đề nghị',
  swapWithEmployeeId: 'Mã người đổi cùng',
  newCheckInAt: 'Giờ vào đề nghị',
  newCheckOutAt: 'Giờ ra đề nghị',
};

/** Các trường dành riêng cho đơn nghỉ phép; đơn làm thêm giờ không có (xem `detailFieldsOf`). */
const LEAVE_ONLY_FIELDS: readonly string[] = ['duration', 'groupCount', 'startTime', 'endTime', 'plannedMinutes'];

/**
 * Nhãn thông tin bổ sung theo loại đơn. Đơn làm thêm giờ không dùng "Số lượng nghỉ", "Số khoản nghỉ", "Bắt đầu",
 * "Kết thúc" (của nghỉ phép; giờ bắt đầu/kết thúc chỉ là của khoảng đầu): chi tiết OT hiển thị riêng (số khoảng, tổng giờ,
 * bảng các khoảng, sáng hôm sau).
 */
export function detailFieldsOf(kind: string): Record<string, string> {
  // Đơn vắng mặt nhiều khoảng: số khoảng thay cho số khoản nghỉ.
  if (kind === 'ABSENCE') return { ...detailFields, groupCount: 'Số khoảng vắng' };
  if (kind !== 'OT') return detailFields;
  return Object.fromEntries(Object.entries(detailFields).filter(([key]) => !LEAVE_ONLY_FIELDS.includes(key)));
}

/** Số lượng nghỉ kèm đơn vị của loại nghỉ: "2,5 ngày" hoặc "8 giờ"; chưa biết đơn vị (API cũ) thì chỉ có số. */
export function leaveQuantityLabel(value: unknown, unit: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  const text = String(Math.round(n * 100) / 100).replace('.', ',');
  return unit === 'HOURS' ? `${text} giờ` : unit === 'DAYS' ? `${text} ngày` : text;
}

export const states: Record<string, string> = {
  PENDING: 'Chờ duyệt',
  PEER_CONFIRMED: 'Đã xác nhận đổi ca',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  CANCELLED: 'Đã rút / hủy',
  REVERSED: 'Đã hủy phê duyệt',
  DISBURSED: 'Đã giải ngân',
  REPAID: 'Đã thu hồi',
};

export const statusTone = (s: string): string => {
  switch (s) {
    case 'APPROVED':
      return 'bg-emerald-50 text-emerald-700';
    case 'REJECTED':
      return 'bg-rose-50 text-rose-700';
    case 'CANCELLED':
      return 'bg-slate-100 text-slate-600';
    case 'REVERSED':
      return 'bg-orange-50 text-orange-800';
    case 'PENDING':
      return 'bg-orange-50 text-orange-600';
    case 'PEER_CONFIRMED':
      return 'bg-sky-50 text-sky-700';
    case 'DISBURSED':
      return 'bg-indigo-50 text-indigo-700';
    case 'REPAID':
      return 'bg-teal-50 text-teal-700';
    default:
      return 'bg-slate-50 text-slate-700';
  }
};

/** Màu chip loại đơn trong bảng (nghỉ cam, tăng ca tím, công tác xanh lá, giải trình xanh dương...). */
export const kindChip = (kind: string): string => {
  switch (kind) {
    case 'LEAVE':
      return 'bg-orange-50 text-orange-600';
    case 'OT':
      return 'bg-violet-50 text-violet-600';
    case 'BUSINESS_TRIP':
      return 'bg-emerald-50 text-emerald-700';
    case 'ATTENDANCE':
      return 'bg-blue-50 text-[#2563eb]';
    case 'ABSENCE':
      return 'bg-rose-50 text-rose-700';
    case 'SHIFT_CHANGE':
      return 'bg-teal-50 text-teal-700';
    case 'ADVANCE':
      return 'bg-amber-50 text-amber-700';
    case 'PROFILE':
      return 'bg-slate-100 text-slate-700';
    default:
      return 'bg-slate-100 text-slate-600';
  }
};

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

export type ApprovalTab = 'ALL' | 'MINE' | 'PROCESSING' | 'DONE';

/** Tên hiển thị của từng tab (cũng là nhãn thẻ tổng ở hàng thẻ thống kê). */
export const TAB_LABEL: Readonly<Record<ApprovalTab, string>> = {
  MINE: 'Chờ tôi duyệt',
  PROCESSING: 'Đang xử lý',
  DONE: 'Đã xử lý',
  ALL: 'Tất cả',
};

/**
 * Tab từ `?tab=`. Giá trị lạ hoặc đã bỏ (liên kết cũ `OVERDUE`) rơi về tab mặc định "Chờ tôi duyệt"; `DONE_MONTH` (thẻ
 * tổng quan cũ "Đã xử lý tháng này") nay là tab "Đã xử lý".
 */
export function normalizeTab(raw: string | null | undefined): ApprovalTab {
  const tab = (raw ?? '').trim().toUpperCase();
  if (tab === 'ALL' || tab === 'MINE' || tab === 'PROCESSING' || tab === 'DONE') return tab;
  return tab === 'DONE_MONTH' ? 'DONE' : 'MINE';
}

export interface ActionAbility {
  /** Đơn duyệt trực tiếp mà người dùng được duyệt. */
  eligible: (r: Row) => boolean;
  /** Đơn đang chạy qua quy trình mà người dùng được thao tác. */
  procedureActionable: (r: Row) => boolean;
}

/** Đơn đang chờ và đến lượt người dùng xử lý. */
export const isMine = (r: Row, a: ActionAbility) => isPendingStatus(r.status) && (a.eligible(r) || a.procedureActionable(r));
/** Đơn đang chờ nhưng chưa đến lượt người dùng (đang ở bước của người khác hoặc không có quyền xử lý). */
export const isProcessing = (r: Row, a: ActionAbility) => isPendingStatus(r.status) && !isMine(r, a);
export const isDone = (r: Row) => !isPendingStatus(r.status);

/** Ngày đơn được xử lý xong (duyệt, từ chối...) nếu có. */
export function decidedAt(r: Row): string {
  const v = (r.approvedAt ?? r.approved_at ?? r.reviewedAt ?? r.reviewed_at ?? r.updatedAt ?? r.updated_at ?? '') as unknown;
  return typeof v === 'string' ? v : '';
}

export interface ApprovalCounts {
  all: number;
  mine: number;
  processing: number;
  done: number;
}

export function approvalCounts(rows: readonly Row[], a: ActionAbility): ApprovalCounts {
  return {
    all: rows.length,
    mine: rows.filter((r) => isMine(r, a)).length,
    processing: rows.filter((r) => isProcessing(r, a)).length,
    done: rows.filter(isDone).length,
  };
}

export interface ApprovalFilter {
  tab: ApprovalTab;
  /**
   * Tháng đang xem (YYYY-MM) theo ngày áp dụng của đơn; rỗng hoặc không có = tất cả các tháng. Chỉ áp cho tab "Đã xử lý" và
   * "Tất cả": hai tab chờ luôn hiện mọi đơn chờ để không sót đơn chờ ở tháng khác. Khoảng "Ngày công" nhập tay (`from`, `to`)
   * thắng tháng và áp cho mọi tab.
   */
  month?: string;
  kind: string;
  department: string;
  status: string;
  search: string;
  from: string;
  to: string;
}

const VN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Ngày YYYY-MM-DD (theo giờ Việt Nam) của một mốc ngày hoặc giờ trong đơn; không đọc được thì rỗng. */
function dayOf(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? VN_DAY.format(new Date(ms)) : '';
}

/**
 * Khoảng ngày đơn được áp dụng vào công: nghỉ phép và công tác theo từ ngày - đến ngày, làm thêm giờ theo ngày làm,
 * giải trình công theo ngày giải trình. Đơn không có ngày áp dụng (ví dụ tạm ứng, đính chính hồ sơ) dùng ngày gửi.
 */
export function appliedDateRange(
  r: Pick<Row, 'fromDate' | 'toDate' | 'workDate' | 'requestDate' | 'created'> & { fromAt?: unknown; toAt?: unknown },
): { from: string; to: string } {
  // Đơn tuỳ chỉnh không có ngày mà có thời điểm bắt đầu / kết thúc.
  const from = dayOf(r.fromDate) || dayOf(r.workDate) || dayOf(r.requestDate) || dayOf(r.fromAt);
  if (!from) {
    const created = dayOf(r.created);
    return { from: created, to: created };
  }
  const to = dayOf(r.toDate) || dayOf(r.toAt) || from;
  return { from, to: to < from ? from : to };
}

/** Số đơn tối đa mỗi loại khi xem "Tất cả các tháng" (đơn chờ xếp trước); quá thì máy chủ cắt và báo `meta.truncated`. */
export const ALL_MONTHS_LIMIT = 5000;

/**
 * Khoảng ngày áp dụng cần NẠP từ máy chủ: khoảng "Ngày công" nhập tay thắng, không thì tháng đang chọn; rỗng cả hai = nạp tất
 * cả các tháng (có giới hạn). Hai tab chờ luôn cần mọi đơn chờ nên truy vấn kèm `includePending=1` (xem `appliedListQuery`).
 */
export function loadRangeOf(f: Pick<ApprovalFilter, 'month' | 'from' | 'to'>): { from: string; to: string } {
  if (f.from || f.to) return { from: f.from, to: f.to };
  if (f.month && isMonthKey(f.month)) return monthRange(f.month);
  return { from: '', to: '' };
}

/** Tham số query của danh sách đơn theo khoảng nạp: khoảng ngày áp dụng + mọi đơn chờ; không có khoảng thì giới hạn số đơn. */
export function appliedListQuery(range: { from: string; to: string }): string[] {
  if (!range.from && !range.to) return [`limit=${ALL_MONTHS_LIMIT}`];
  return [
    range.from ? `appliedFrom=${range.from}` : '',
    range.to ? `appliedTo=${range.to}` : '',
    'includePending=1',
  ].filter(Boolean);
}

/** Khoảng ngày áp dụng của đơn có giao với tháng YYYY-MM không (đơn nhiều ngày / vắt tháng thuộc mọi tháng nó chạm tới). */
export function inMonth(r: Row, month: string | undefined): boolean {
  if (!month || !isMonthKey(month)) return true;
  const range = monthRange(month);
  const applied = appliedDateRange(r);
  return applied.to >= range.from && applied.from <= range.to;
}

/** Tháng có áp cho tab này không: chỉ khi không nhập tay khoảng ngày công, và chỉ cho "Đã xử lý" / "Tất cả". */
const monthAppliesTo = (f: Pick<ApprovalFilter, 'tab' | 'month' | 'from' | 'to'>) =>
  Boolean(f.month) && !f.from && !f.to && (f.tab === 'DONE' || f.tab === 'ALL');

export function filterApprovals(rows: readonly Row[], f: ApprovalFilter, a: ActionAbility): Row[] {
  const needle = fold(f.search);
  const byMonth = monthAppliesTo(f);
  return rows.filter((r) => {
    if (f.tab === 'MINE' && !isMine(r, a)) return false;
    if (f.tab === 'PROCESSING' && !isProcessing(r, a)) return false;
    if (f.tab === 'DONE' && !isDone(r)) return false;
    if (f.kind && r.source.kind !== f.kind) return false;
    if (f.department && r.department !== f.department) return false;
    if (f.status && (f.status === 'PENDING' ? !isPendingStatus(r.status) : r.status !== f.status)) return false;
    // Lọc theo NGÀY ÁP DỤNG của đơn (ngày nghỉ, ngày làm thêm, ngày giải trình, ngày công tác), không theo ngày gửi:
    // đơn được giữ lại khi khoảng áp dụng của nó giao với khoảng lọc.
    const applied = appliedDateRange(r);
    if (f.from && applied.to < f.from) return false;
    if (f.to && applied.from > f.to) return false;
    if (byMonth && !inMonth(r, f.month)) return false;
    if (!needle) return true;
    return fold(`${r.employeeName} ${r.employeeCode} ${r.department} ${r.reasonLabel} ${r.descriptionText} ${r.id} ${rowKindLabel(r)}`).includes(needle);
  });
}

/** Số dòng của từng tab dưới bộ lọc đang bật (tháng chỉ tính cho "Đã xử lý" và "Tất cả"): số ở tab luôn bằng số dòng của tab. */
export function tabCounts(rows: readonly Row[], f: ApprovalFilter, a: ActionAbility): ApprovalCounts {
  const count = (tab: ApprovalTab) => filterApprovals(rows, { ...f, tab }, a).length;
  return { all: count('ALL'), mine: count('MINE'), processing: count('PROCESSING'), done: count('DONE') };
}

/** Đơn đang chờ ở NGOÀI tháng đang xem (vẫn hiện ở hai tab chờ); dùng để báo nhẹ. Rỗng khi không lọc theo tháng. */
export function pendingOutsideMonth(rows: readonly Row[], f: ApprovalFilter, a: ActionAbility): { total: number; mine: number } {
  if (!f.month || f.from || f.to) return { total: 0, mine: 0 };
  let total = 0;
  let mine = 0;
  for (const r of rows) {
    if (!isPendingStatus(r.status) || inMonth(r, f.month)) continue;
    total += 1;
    if (isMine(r, a)) mine += 1;
  }
  return { total, mine };
}

export function pageOf<T>(items: readonly T[], page: number, size: number): { items: T[]; from: number; to: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(Math.max(1, page), pages);
  const start = (p - 1) * size;
  const slice = items.slice(start, start + size);
  return { items: slice, from: items.length ? start + 1 : 0, to: start + slice.length, pages };
}

export interface FlowStep {
  key: string;
  label: string;
  person?: string;
  time?: string;
  sub: string;
  state: 'done' | 'current' | 'todo' | 'rejected';
  /** Bước có từ 2 người duyệt: từng người và trạng thái (đã duyệt / đang chờ / không cần duyệt nữa...). */
  approvers?: ApproverView[];
  /** Cách duyệt của bước nhiều người, ví dụ "Cần cả hai người duyệt". */
  modeLabel?: string;
}

type FlowProgressStep = {
  id: string;
  name: string;
  status: string;
  order: number;
  completedAt?: string;
  roleTitle?: string;
  approvalMode?: ApprovalModeView;
  approvers?: ApproverView[];
};

/**
 * Người duyệt của đơn không có tóm tắt từ quy trình (duyệt trực tiếp, hoặc Procedure chưa trả lời): giữ như cũ, một
 * người — người đã quyết định, hoặc người duyệt dự kiến khi đơn còn chờ.
 */
export function approverFallback(r: Row): { name: string; status: ApproverStatus } | null {
  const pending = isPendingStatus(r.status);
  if (pending) {
    const name = procedureFieldsOf(r).currentAssigneeName;
    return name ? { name, status: 'pending' } : null;
  }
  const name = r.approvedByName || (typeof r.approved_by_name === 'string' ? r.approved_by_name : '');
  if (!name) return null;
  if (r.status === 'REJECTED') return { name, status: 'rejected' };
  if (['APPROVED', 'DISBURSED', 'REPAID', 'REVERSED'].includes(r.status)) return { name, status: 'approved' };
  return null;
}

/**
 * Đơn duyệt trực tiếp "tất cả phải duyệt" bị từ chối: lượt duyệt đã ghi chỉ có người đã duyệt; thêm người từ chối (người
 * quyết định cuối của đơn) để cột / chi tiết thấy đủ.
 */
export function withDirectRejecter(r: Row, summary: ApprovalSummaryView | undefined): ApprovalSummaryView | undefined {
  if (!summary || r.status !== 'REJECTED') return summary;
  const fallback = approverFallback(r);
  if (!fallback || summary.approvers.some((item) => item.actorName === fallback.name && item.status === 'rejected')) return summary;
  return {
    ...summary,
    approvers: [
      ...summary.approvers.filter((item) => item.status === 'approved'),
      { stepId: 'direct', stepName: 'Duyệt trực tiếp', label: fallback.name, actorName: fallback.name, status: 'rejected' },
    ],
  };
}

/** Tóm tắt người duyệt để sắp xếp cột: của quy trình nếu có, không thì dựng từ người duyệt trực tiếp. */
export function rowApprovalSummary(
  r: Row,
  summary: ApprovalSummaryView | undefined,
): ApprovalSummaryView | null {
  if (summary) return summary;
  const fallback = approverFallback(r);
  if (!fallback) return null;
  return {
    approvedCount: fallback.status === 'approved' ? 1 : 0,
    requiredCount: 1,
    approvers: [{ stepId: 'direct', stepName: 'Duyệt', label: fallback.name, status: fallback.status }],
  };
}

/** Bước nhiều người duyệt ở chế độ tất cả, còn người chờ: "1/2 đã duyệt". */
function partialLabel(step: FlowProgressStep): string | null {
  const approvers = step.approvers ?? [];
  if (step.approvalMode !== 'all' || approvers.length < 2) return null;
  if (!approvers.some((item) => item.status === 'pending')) return null;
  const done = approvers.filter((item) => item.status === 'approved').length;
  return `${done}/${approvers.length} đã duyệt`;
}

function dmHm(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, x) => ({ ...acc, [x.type]: x.value }), {});
  return `${p.day}/${p.month} ${p.hour}:${p.minute}`;
}

/**
 * Các bước của quy trình phê duyệt: người gửi, rồi từng bước duyệt. Đơn đi qua Procedure Engine lấy danh sách bước thật
 * từ tiến độ; đơn duyệt trực tiếp chỉ có hai bước (người gửi, người duyệt) vì không có chuỗi bước nào khác để bịa ra.
 */
export function flowSteps(
  row: Row,
  progress: { status?: string; currentStepId?: string; steps: FlowProgressStep[] } | null,
  /** Đơn duyệt trực tiếp "tất cả phải duyệt": ai đã duyệt / ai chờ (GET /request-direct-approvals). */
  direct?: ApprovalSummaryView | null,
): FlowStep[] {
  const submittedTime = row.created ? formatDateTime(row.created) || dmHm(row.created) : '';
  const submitted: FlowStep = {
    key: 'submit',
    label: 'Người gửi',
    person: row.employeeName,
    time: submittedTime,
    sub: 'Đã gửi',
    state: 'done',
  };
  if (progress?.steps?.length) {
    const rejected = progress.status === 'rejected';
    const steps = [...progress.steps].sort((a, b) => a.order - b.order);
    const lastDecidedIndex = steps.reduce(
      (last, s, idx) => (['completed', 'approved', 'done', 'rejected', 'returned'].includes(s.status) ? idx : last),
      -1,
    );
    return [
      submitted,
      ...steps.map((s, stepIndex): FlowStep => {
        const done = ['completed', 'approved', 'done'].includes(s.status);
        const current = s.id === progress.currentStepId || ['active', 'in_progress', 'pending', 'running'].includes(s.status);
        const failed = ['rejected', 'returned'].includes(s.status) || (rejected && current);
        // Người duyệt của đơn chỉ thay cho nhãn trống ở bước cuối đã xử lý, không gán cho các bước trước.
        const person =
          personNamesOf(s.roleTitle) ||
          ((done || failed) && stepIndex === lastDecidedIndex
            ? row.approvedByName || (row.approved_by_name as string) || ''
            : '');
        const time = (done || failed) && s.completedAt ? formatDateTime(s.completedAt) || dmHm(s.completedAt) : '';
        const statusLabel = done ? 'Đã duyệt' : failed ? 'Từ chối' : current ? 'Đang chờ duyệt' : 'Chưa xử lý';
        // Bước nhiều người duyệt: liệt kê từng người (thay cho nhãn gộp), kèm cách duyệt.
        const many = (s.approvers?.length ?? 0) >= 2 ? s.approvers : undefined;
        const modeLabel = many ? approvalModeLabel(s.approvalMode, many.length) : null;
        return {
          key: s.id,
          label: s.name,
          person: many ? undefined : person,
          time,
          sub: (current && !failed && partialLabel(s)) || statusLabel,
          state: failed ? 'rejected' : done ? 'done' : current ? 'current' : 'todo',
          ...(many ? { approvers: many } : {}),
          ...(modeLabel ? { modeLabel } : {}),
        };
      }),
    ];
  }
  const f = procedureFieldsOf(row);
  const finished = !isPendingStatus(row.status);
  const rejected = row.status === 'REJECTED';
  const stepName = f.currentStepName || 'Người duyệt';
  const decidedRaw = decidedAt(row);
  const decidedTime = finished && decidedRaw ? formatDateTime(decidedRaw) || dmHm(decidedRaw) : '';
  const approverName = (row.approvedByName || row.approved_by_name || f.currentAssigneeName || (finished ? 'Cấp quản lý' : '')) as string;
  const directStatus = finished
    ? (rejected ? 'Từ chối' : row.status === 'CANCELLED' ? 'Đã rút' : 'Đã duyệt')
    : 'Đang chờ duyệt';

  // Duyệt trực tiếp có 2 người duyệt ở chế độ tất cả: liệt kê từng người thay cho một tên.
  const many = direct && direct.approvers.length >= 2 ? direct : null;
  return [
    submitted,
    {
      key: 'approve',
      label: stepName,
      person: many ? undefined : personNamesOf(approverName),
      time: decidedTime,
      sub: many && !finished ? `${many.approvedCount}/${many.requiredCount} đã duyệt` : directStatus,
      state: rejected ? 'rejected' : finished ? 'done' : 'current',
      ...(many
        ? {
            approvers: many.approvers.map((item) => ({
              slotId: item.slotId,
              label: item.label,
              status: item.status,
              actorName: item.actorName,
              at: item.at,
              resolvedByName: item.resolvedByName,
              isMe: item.isMe,
              comment: item.comment,
            })),
            modeLabel: approvalModeLabel('all', many.requiredCount) ?? undefined,
          }
        : {}),
    },
  ];
}
