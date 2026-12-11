import { BadRequestException } from '@nestjs/common';
import type { HrmRequestKind } from '@enterprise-platform/contracts-hrm';
import { requireDate } from './hrm-validation.js';

/**
 * Lọc danh sách đơn theo NGÀY ÁP DỤNG (ngày nghỉ, làm thêm, công tác, giải trình) ngay ở máy chủ, để màn "Đơn từ cần xử lý"
 * chỉ nạp tháng đang xem thay vì mọi đơn từ trước tới nay. Tham số query (đều tuỳ chọn, tương thích ngược):
 *  - `appliedFrom`, `appliedTo` (YYYY-MM-DD): đơn được giữ khi khoảng áp dụng của nó giao với khoảng này (đơn nhiều ngày /
 *    vắt tháng hiện ở mọi tháng nó chạm tới); thiếu một đầu thì mở đầu đó;
 *  - `includePending=1`: giữ thêm MỌI đơn đang chờ (PENDING, PEER_CONFIRMED) bất kể ngày, để đơn chờ ở tháng khác không bị lọt;
 *  - `limit` (số nguyên dương): chỉ trả tối đa chừng đó đơn, đơn chờ xếp trước rồi tới đơn mới nhất; `meta.total` là số đơn
 *    khớp bộ lọc và `meta.truncated` báo có bị cắt hay không.
 * Cột so sánh là cột thật của từng bảng (có chỉ mục, migration 0099) chứ không bọc hàm, để dùng được chỉ mục.
 */
export interface AppliedRangeQuery {
  appliedFrom?: string;
  appliedTo?: string;
  includePending?: string;
  limit?: string;
}

export interface AppliedRange {
  from?: string;
  to?: string;
  includePending: boolean;
  limit?: number;
}

export const APPLIED_RANGE_MAX_LIMIT = 20000;

export function parseAppliedRange(query: AppliedRangeQuery): AppliedRange {
  const from = query.appliedFrom?.trim() || undefined;
  const to = query.appliedTo?.trim() || undefined;
  if (from) requireDate(from, 'Từ ngày áp dụng');
  if (to) requireDate(to, 'Đến ngày áp dụng');
  let limit: number | undefined;
  if (query.limit !== undefined && query.limit !== '') {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1)
      throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message: 'Giới hạn số đơn không hợp lệ.' });
    limit = Math.min(limit, APPLIED_RANGE_MAX_LIMIT);
  }
  return { from, to, includePending: query.includePending === '1', limit };
}

const PENDING_SQL = `IN ('PENDING','PEER_CONFIRMED')`;
const VN_TZ = `'Asia/Ho_Chi_Minh'`;

/**
 * Điều kiện SQL của khoảng áp dụng trên bảng `kind` (bí danh / tên bảng `q`), tham số bắt đầu từ `$nextIndex`.
 * Ngày áp dụng khớp `appliedDateRange` của giao diện: nghỉ phép / công tác theo từ ngày - đến ngày, làm thêm theo ngày làm,
 * giải trình theo ngày giải trình, đơn tuỳ chỉnh theo thời điểm bắt đầu - kết thúc (giờ Việt Nam), không có thì ngày gửi.
 */
export function appliedRangeFilter(
  kind: HrmRequestKind,
  q: string,
  nextIndex: number,
  range: AppliedRange,
): { sql: string; params: unknown[] } {
  if (!range.from && !range.to) return { sql: 'TRUE', params: [] };
  const params: unknown[] = [];
  const from = range.from ? `$${nextIndex + params.push(range.from) - 1}` : null;
  const to = range.to ? `$${nextIndex + params.push(range.to) - 1}` : null;
  const parts: string[] = [];
  if (kind === 'leave' || kind === 'business_trip' || kind === 'shift_change') {
    if (from) parts.push(`${q}.to_date >= ${from}::date`);
    if (to) parts.push(`${q}.from_date <= ${to}::date`);
  } else if (kind === 'ot' || kind === 'absence') {
    if (from) parts.push(`${q}.work_date >= ${from}::date`);
    if (to) parts.push(`${q}.work_date <= ${to}::date`);
  } else if (kind === 'correction') {
    if (from) parts.push(`${q}.request_date >= ${from}::date`);
    if (to) parts.push(`${q}.request_date <= ${to}::date`);
  } else if (kind === 'custom') {
    // Có thời điểm bắt đầu thì lấy khoảng [from_at, to_at]; không có thì lấy ngày gửi.
    const start = (v: string) => `((${v}::date)::timestamp AT TIME ZONE ${VN_TZ})`;
    const endExclusive = (v: string) => `(((${v}::date + 1))::timestamp AT TIME ZONE ${VN_TZ})`;
    const timed: string[] = [`${q}.from_at IS NOT NULL`];
    const created: string[] = [`${q}.from_at IS NULL`];
    if (from) {
      timed.push(`COALESCE(${q}.to_at, ${q}.from_at) >= ${start(from)}`);
      created.push(`${q}.created_at >= ${start(from)}`);
    }
    if (to) {
      timed.push(`${q}.from_at < ${endExclusive(to)}`);
      created.push(`${q}.created_at < ${endExclusive(to)}`);
    }
    parts.push(`((${timed.join(' AND ')}) OR (${created.join(' AND ')}))`);
  } else {
    // Tạm ứng, đính chính hồ sơ: không có ngày áp dụng, dùng ngày gửi.
    if (from) parts.push(`${q}.created_at >= (${from}::date)::timestamp AT TIME ZONE ${VN_TZ}`);
    if (to) parts.push(`${q}.created_at < ((${to}::date + 1))::timestamp AT TIME ZONE ${VN_TZ}`);
  }
  const inRange = `(${parts.join(' AND ')})`;
  return {
    sql: range.includePending ? `(${q}.status ${PENDING_SQL} OR ${inRange})` : inRange,
    params,
  };
}

/** Thứ tự khi có `limit`: đơn chờ trước, rồi mới nhất trước (để cắt bớt thì cắt đơn đã xử lý cũ). */
export function appliedRangeOrder(q: string, fallback: string, range: AppliedRange): string {
  return range.limit ? `(${q}.status ${PENDING_SQL}) DESC, ${fallback}` : fallback;
}

/** `meta` kèm số đơn khớp và cờ bị cắt; chỉ đếm lại khi số dòng trả về chạm giới hạn. */
export async function appliedRangeMeta(
  range: AppliedRange,
  returned: number,
  count: () => Promise<number>,
): Promise<{ total: number; truncated: boolean }> {
  if (!range.limit || returned < range.limit) return { total: returned, truncated: false };
  const total = await count();
  return { total, truncated: total > returned };
}
