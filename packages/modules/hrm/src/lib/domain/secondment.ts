/**
 * Quy tắc thuần của lệnh điều động (không DB, không NestJS).
 *
 * - Một nhân viên không có hai lệnh đang chờ duyệt / có hiệu lực chồng ngày.
 * - Ngày tính theo giờ Việt Nam, cả hai đầu.
 * - Sau khi duyệt chỉ được đổi NGÀY (kéo dài, rút ngắn, kết thúc sớm) — không cần duyệt lại; đổi nhân viên hoặc QLTT thì
 *   huỷ và lập lệnh mới.
 * - Hồ sơ Quy trình: hoàn thành → có hiệu lực; từ chối → không duyệt; huỷ → đã huỷ; mở lại (đang chạy) → chờ duyệt;
 *   huỷ hiệu lực → về nháp để gửi duyệt lại.
 */
import type {
  HrmSecondmentDisplayStatus,
  HrmSecondmentStatus,
} from '@enterprise-platform/contracts-hrm';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SecondmentRuleError extends Error {
  constructor(
    message: string,
    readonly kind: 'validation' | 'conflict' = 'validation',
  ) {
    super(message);
  }
}

export function isValidDate(value: unknown): value is string {
  return typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** Kiểm khoảng ngày: đủ định dạng, "đến ngày" không trước "từ ngày", không dài quá 3 năm. */
export function assertDateRange(fromDate: unknown, toDate: unknown): { fromDate: string; toDate: string } {
  if (!isValidDate(fromDate)) throw new SecondmentRuleError('"Từ ngày" không hợp lệ.');
  if (!isValidDate(toDate)) throw new SecondmentRuleError('"Đến ngày" không hợp lệ.');
  if (toDate < fromDate) throw new SecondmentRuleError('"Đến ngày" phải từ "Từ ngày" trở đi.');
  const days = (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000;
  if (days > 3 * 366) throw new SecondmentRuleError('Thời gian điều động tối đa 3 năm.');
  return { fromDate, toDate };
}

export interface SecondmentInput {
  employeeId: string;
  destination: string;
  projectId: string | null;
  projectLabel: string | null;
  fromDate: string;
  toDate: string;
  actingManagerUserId: string;
  reason: string | null;
  definitionId: string | null;
  submit: boolean;
}

const clip = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** Chuẩn hoá lệnh mới; ném lỗi tiếng Việt khi thiếu/sai. */
export function parseSecondmentInput(body: Record<string, unknown> | null | undefined): SecondmentInput {
  const input = body ?? {};
  if (!isUuid(input['employeeId'])) throw new SecondmentRuleError('Chọn nhân viên được điều động.');
  const destination = clip(input['destination'], 300);
  if (!destination) throw new SecondmentRuleError('Nhập nơi điều động đến (dự án / phòng ban).');
  if (!isUuid(input['actingManagerUserId'])) throw new SecondmentRuleError('Chọn người quản lý trực tiếp tạm thời.');
  const { fromDate, toDate } = assertDateRange(input['fromDate'], input['toDate']);
  const projectId = input['projectId'] == null || input['projectId'] === '' ? null : input['projectId'];
  if (projectId !== null && !isUuid(projectId)) throw new SecondmentRuleError('Dự án liên quan không hợp lệ.');
  const definitionId = input['definitionId'] == null || input['definitionId'] === '' ? null : input['definitionId'];
  if (definitionId !== null && !isUuid(definitionId)) throw new SecondmentRuleError('Quy trình duyệt không hợp lệ.');
  return {
    employeeId: input['employeeId'] as string,
    destination,
    projectId: projectId as string | null,
    projectLabel: projectId ? clip(input['projectLabel'], 300) : null,
    fromDate,
    toDate,
    actingManagerUserId: (input['actingManagerUserId'] as string).toLowerCase(),
    reason: clip(input['reason'], 2000),
    definitionId: definitionId as string | null,
    submit: input['submit'] !== false,
  };
}

/** Hai khoảng ngày [a1, a2] và [b1, b2] có giao nhau (tính cả hai đầu). */
export function rangesOverlap(a: { fromDate: string; toDate: string }, b: { fromDate: string; toDate: string }): boolean {
  return a.fromDate <= b.toDate && b.fromDate <= a.toDate;
}

/** Trạng thái hiển thị: có hiệu lực nhưng đã qua "đến ngày" thì là Hết hạn. */
export function displayStatusOf(status: HrmSecondmentStatus, toDate: string, today: string): HrmSecondmentDisplayStatus {
  return status === 'EFFECTIVE' && toDate < today ? 'EXPIRED' : status;
}

/** Trạng thái được giữ chỗ khoảng ngày (không cho lệnh khác chồng lên). */
export const BLOCKING_STATUSES: readonly HrmSecondmentStatus[] = ['PENDING', 'EFFECTIVE'];

/** Được đổi ngày: nháp, chờ duyệt, có hiệu lực (kể cả đã hết hạn — kéo dài lại). */
export function assertCanChangeDates(status: HrmSecondmentStatus): void {
  if (!['DRAFT', 'PENDING', 'EFFECTIVE'].includes(status))
    throw new SecondmentRuleError('Lệnh đã không duyệt hoặc đã huỷ, không sửa ngày được.', 'conflict');
}

/** Kết thúc sớm: chỉ lệnh có hiệu lực, ngày kết thúc trong khoảng [từ ngày, đến ngày). */
export function endEarlyDate(
  order: { status: HrmSecondmentStatus; fromDate: string; toDate: string },
  endDate: string,
): string {
  if (order.status !== 'EFFECTIVE') throw new SecondmentRuleError('Chỉ kết thúc sớm được lệnh đang có hiệu lực.', 'conflict');
  if (!isValidDate(endDate)) throw new SecondmentRuleError('Ngày kết thúc không hợp lệ.');
  if (endDate < order.fromDate)
    throw new SecondmentRuleError('Lệnh chưa bắt đầu tới ngày này: hãy huỷ lệnh thay vì kết thúc sớm.', 'conflict');
  if (endDate >= order.toDate) throw new SecondmentRuleError('Ngày kết thúc sớm phải trước "Đến ngày" hiện tại.');
  return endDate;
}

export function assertCanCancel(status: HrmSecondmentStatus): void {
  if (!['DRAFT', 'PENDING', 'EFFECTIVE'].includes(status))
    throw new SecondmentRuleError('Lệnh đã kết thúc, không huỷ được.', 'conflict');
}

/** Trạng thái lệnh theo trạng thái hồ sơ Quy trình (null = giữ nguyên). */
export function statusFromProcedure(
  current: HrmSecondmentStatus,
  procedureStatus: string,
): HrmSecondmentStatus | null {
  if (current === 'CANCELLED' || current === 'REJECTED') return null;
  switch (procedureStatus) {
    case 'completed':
      return current === 'EFFECTIVE' ? null : 'EFFECTIVE';
    case 'rejected':
      return 'REJECTED';
    case 'cancelled':
      return 'CANCELLED';
    case 'running':
      return current === 'PENDING' ? null : 'PENDING';
    case 'reversed':
      return 'DRAFT';
    default:
      return null;
  }
}
