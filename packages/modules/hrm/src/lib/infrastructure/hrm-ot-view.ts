import type { HrmOtGroupRange, HrmOtRequest } from '@enterprise-platform/contracts-hrm';
import { isoDate } from './hrm-time.js';

/** `next_day_rest` đọc từ DB: giá trị lạ hoặc cột chưa có (tenant cũ) thì không trả, để giao diện hiện "Chưa khai báo". */
export function nextDayRestOf(
  value: unknown,
): 'NONE' | 'HALF' | 'FULL' | undefined {
  return value === 'NONE' || value === 'HALF' || value === 'FULL'
    ? value
    : undefined;
}

/** Các khoảng của đơn làm thêm nhiều khoảng (json_agg trong SQL danh sách) thành kiểu trả ra cho giao diện. */
export function otGroupRangesView(
  value: readonly Record<string, unknown>[],
): HrmOtGroupRange[] {
  return value.map((g) => ({
    id: g.id as string,
    workDate: isoDate(g.workDate),
    startTime: String(g.startTime),
    endTime: String(g.endTime),
    fromAt: g.fromAt ? new Date(String(g.fromAt)).toISOString() : null,
    toAt: g.toAt ? new Date(String(g.toAt)).toISOString() : null,
    plannedMinutes: Number(g.plannedMinutes),
    nextDayRest: nextDayRestOf(g.nextDayRest),
    status: g.status as HrmOtGroupRange['status'],
  }));
}

/**
 * Thêm tổng phút đăng ký của cả đơn (đơn nhiều khoảng cộng mọi khoảng, đơn một khoảng là chính nó) và số phút chỉ có ở đơn
 * một khoảng.
 */
export function withOtMinutes(ot: HrmOtRequest): HrmOtRequest {
  return {
    ...ot,
    totalMinutes: ot.groupRanges?.length
      ? ot.groupRanges.reduce((total, range) => total + range.plannedMinutes, 0)
      : ot.plannedMinutes,
    singleRangeMinutes: ot.groupId ? null : ot.plannedMinutes,
  };
}
