/** Hàm thuần cho màn Đơn từ của tôi: lọc theo tháng, nhóm trạng thái, số liệu thẻ tổng quan, nhãn trạng thái. */
import { shiftMonth } from './hrm-timesheet-format';

/** Phần tối thiểu của một dòng đơn mà bảng danh sách, thẻ tổng quan và bộ lọc cần. */
export interface MyRequestRow {
  id: string;
  code: string;
  kind: string;
  typeName: string;
  createdAt: string;
  rawCreatedAt?: string;
  /** Tháng (YYYY-MM) của thời gian đơn; bộ lọc tháng dùng nó, không có thì rơi về tháng tạo đơn. */
  periodMonth?: string;
  effectiveDate: string;
  duration: string;
  reason: string;
  description: string;
  approver: string;
  workflowStatus: string;
  requestStatus: string;
  statusText: string;
  /** Họ tên người được làm hộ khi đây là đơn MÌNH tạo hộ người khác (xem lại, chỉ xem); vắng với đơn của chính mình. */
  proxyForName?: string;
}

/** Phạm vi danh sách: mọi đơn, đơn của chính mình, hay đơn mình đã tạo hộ người khác. */
export type RequestScopeFilter = 'ALL' | 'OWN' | 'PROXY';

export const REQUEST_SCOPE_OPTIONS: readonly { value: RequestScopeFilter; label: string }[] = [
  { value: 'ALL', label: 'Tất cả đơn' },
  { value: 'OWN', label: 'Đơn của tôi' },
  { value: 'PROXY', label: 'Tôi tạo hộ' },
];

export function matchesScope(row: Pick<MyRequestRow, 'proxyForName'>, scope: RequestScopeFilter): boolean {
  if (scope === 'ALL') return true;
  return scope === 'PROXY' ? Boolean(row.proxyForName) : !row.proxyForName;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Họ tên người được làm hộ nếu đơn là đơn mình tạo hộ người khác (API trả `createdByMe` ở danh sách "tôi tạo hộ" và
 * `employeeId` là chủ đơn); rỗng với đơn của chính mình hoặc đơn tạo hộ do người khác làm cho mình.
 */
export function proxyForNameOf(raw: Record<string, unknown>, ownEmployeeId: string): string | undefined {
  if (raw['createdByMe'] !== true || raw['employeeId'] === ownEmployeeId) return undefined;
  const name = raw['onBehalfOfName'];
  return typeof name === 'string' && name.trim() ? name.trim() : 'nhân viên khác';
}

/**
 * Gộp các đơn mình đã tạo hộ vào danh sách đơn của mình. Chỉ nhận dòng API đã đánh dấu `createdByMe` và không phải đơn
 * của chính mình, bỏ dòng trùng id: máy chủ cũ chưa hỗ trợ bộ lọc sẽ trả lại danh sách thường và bị loại ở đây.
 */
export function mergeCreatedOnBehalf(
  own: readonly unknown[],
  proxy: readonly unknown[],
  ownEmployeeId: string,
): unknown[] {
  const seen = new Set(own.map((item) => (isRecord(item) ? item['id'] : undefined)));
  const extra = proxy.filter((item) => {
    if (!isRecord(item) || proxyForNameOf(item, ownEmployeeId) === undefined) return false;
    if (seen.has(item['id'])) return false;
    seen.add(item['id']);
    return true;
  });
  return [...own, ...extra];
}

export type RequestStatusGroup = 'PENDING' | 'APPROVED' | 'REJECTED';

export type RequestStatusFilter = 'ALL' | RequestStatusGroup | 'CANCELLED';

export function isPendingRow(
  row: Pick<MyRequestRow, 'workflowStatus' | 'requestStatus'>,
): boolean {
  if (row.requestStatus === 'CANCELLED') return false;
  return (
    row.workflowStatus === 'PENDING_APPROVAL' ||
    row.workflowStatus === 'PENDING_PEER' ||
    row.workflowStatus === 'SUBMITTED'
  );
}

export function isApprovedRow(
  row: Pick<MyRequestRow, 'workflowStatus' | 'requestStatus'>,
): boolean {
  return (
    row.workflowStatus === 'APPROVED' ||
    row.requestStatus === 'APPLIED' ||
    row.requestStatus === 'DISBURSED'
  );
}

export function isRejectedRow(
  row: Pick<MyRequestRow, 'workflowStatus' | 'requestStatus'>,
): boolean {
  return row.workflowStatus === 'REJECTED';
}

/** Đơn có thuộc nhóm trạng thái lọc không. Màn hình đơn từ đã ẩn đơn rút/hủy trước khi gọi hàm này. */
export function matchesStatusFilter(
  row: Pick<MyRequestRow, 'workflowStatus' | 'requestStatus'>,
  filter: RequestStatusFilter,
): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'PENDING') return isPendingRow(row);
  if (filter === 'APPROVED') return isApprovedRow(row);
  if (filter === 'REJECTED') return isRejectedRow(row);
  return row.requestStatus === 'CANCELLED';
}

/** Tháng (YYYY-MM, giờ Việt Nam) của một thời điểm ISO; rỗng khi không đọc được. */
function monthOfInstant(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return '';
  return new Date(ms + 7 * 3_600_000).toISOString().slice(0, 7);
}

/**
 * Tháng (YYYY-MM) của thời gian đơn: mốc giờ bắt đầu (`fromAt`, đổi sang giờ Việt Nam), rồi các cột ngày (`fromDate`,
 * `workDate`, `requestDate`; lấy đúng ngày ghi, như cách hiển thị). Đơn không có thời gian thì rỗng.
 */
export function requestPeriodMonth(raw: Record<string, unknown>): string {
  const fromAt = monthOfInstant(raw['fromAt']);
  if (fromAt) return fromAt;
  for (const key of ['fromDate', 'workDate', 'requestDate']) {
    const match = typeof raw[key] === 'string' ? /^(\d{4}-\d{2})-\d{2}/.exec(raw[key] as string) : null;
    if (match) return match[1];
  }
  return '';
}

/** Tháng (YYYY-MM) của đơn trên danh sách: theo thời gian của đơn, không có thì theo ngày tạo (giờ Việt Nam). */
export function requestMonthOf(
  row: Pick<MyRequestRow, 'rawCreatedAt' | 'periodMonth'>,
): string {
  return row.periodMonth || monthOfInstant(row.rawCreatedAt);
}

/** Đơn thuộc tháng đã chọn (theo thời gian của đơn); `month` rỗng nghĩa là mọi tháng. */
export function inMonth(
  row: Pick<MyRequestRow, 'rawCreatedAt' | 'periodMonth'>,
  month: string | null,
): boolean {
  return !month || requestMonthOf(row) === month;
}

export interface RequestMonthStats {
  readonly total: number;
  readonly pending: number;
  readonly approved: number;
  readonly rejected: number;
}

/** Số đơn của một tháng theo trạng thái (đơn đã rút/hủy chỉ nằm trong tổng). */
export function monthStats(
  rows: readonly MyRequestRow[],
  month: string,
): RequestMonthStats {
  const inScope = rows.filter((row) => inMonth(row, month));
  return {
    total: inScope.length,
    pending: inScope.filter(isPendingRow).length,
    approved: inScope.filter(isApprovedRow).length,
    rejected: inScope.filter(isRejectedRow).length,
  };
}

/** "Tháng 9" của tháng liền trước một tháng YYYY-MM. */
export function previousMonthLabel(month: string): string {
  return `tháng ${Number(shiftMonth(month, -1).slice(5, 7))}`;
}

export type StatusTone = 'amber' | 'indigo' | 'emerald' | 'rose' | 'slate';

export interface StatusMeta {
  readonly label: string;
  readonly tone: StatusTone;
}

export const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  amber: 'border-amber-200 bg-amber-50 text-amber-700',
  indigo: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  emerald: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  rose: 'border-rose-200 bg-rose-50 text-rose-700',
  slate: 'border-slate-200 bg-slate-50 text-slate-600',
};

/** Nhãn và màu trạng thái một dòng đơn trên danh sách. */
export function rowStatusMeta(
  row: Pick<MyRequestRow, 'workflowStatus' | 'requestStatus'>,
): StatusMeta {
  if (row.requestStatus === 'CANCELLED')
    return { label: 'Đã rút / hủy', tone: 'slate' };
  if (row.workflowStatus === 'APPROVED')
    return { label: 'Đã duyệt', tone: 'emerald' };
  if (row.workflowStatus === 'PENDING_PEER')
    return { label: 'Chờ đồng nghiệp', tone: 'indigo' };
  if (row.workflowStatus === 'REJECTED')
    return { label: 'Đã từ chối', tone: 'rose' };
  return { label: 'Chờ duyệt', tone: 'amber' };
}

/**
 * Trạng thái ở khung chi tiết: ưu tiên kết quả quy trình khi đã có (đã kết thúc/ từ chối), nếu không thì theo đơn.
 * Giữ đúng cách tính của ngăn kéo chi tiết cũ.
 */
export function detailStatusMeta(
  row: Pick<MyRequestRow, 'workflowStatus' | 'statusText'>,
  procedureStatus?: string | null,
): StatusMeta {
  const completed =
    procedureStatus === 'completed' || row.workflowStatus === 'APPROVED';
  const rejected =
    procedureStatus === 'rejected' || row.workflowStatus === 'REJECTED';
  if (completed) {
    return {
      label:
        !row.statusText || row.statusText === 'Chờ phê duyệt'
          ? 'Đã duyệt'
          : row.statusText,
      tone: 'emerald',
    };
  }
  if (rejected) return { label: 'Đã từ chối', tone: 'rose' };
  if (row.workflowStatus === 'PENDING_PEER')
    return { label: row.statusText || 'Chờ đồng nghiệp', tone: 'indigo' };
  return { label: row.statusText || 'Chờ phê duyệt', tone: 'amber' };
}

/** Đơn nào tự chọn lại khi danh sách đổi: giữ đơn đang chọn nếu còn, không thì đơn đầu tiên. */
export function pickSelectedId(
  rows: readonly Pick<MyRequestRow, 'id'>[],
  currentId: string | null,
): string | null {
  if (currentId && rows.some((row) => row.id === currentId)) return currentId;
  return rows[0]?.id ?? null;
}

/** Bốn loại đơn tạo nhanh theo thứ tự hiển thị: nghỉ, tăng ca, công tác, giải trình công. */
export const QUICK_CREATE_KINDS = [
  'leave',
  'ot',
  'business_trip',
  'correction',
] as const;
