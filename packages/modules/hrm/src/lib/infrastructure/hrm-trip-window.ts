import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { calendarDatesOf, resolveRequestTime } from './hrm-request-time.js';
import { requireDate } from './hrm-validation.js';

/** Thời gian công tác đã chốt: mốc giờ (nếu gửi theo từ ngày giờ đến ngày giờ), khoảng ngày và số ngày công tác. */
export interface TripWindow {
  readonly tripAt: { readonly fromAt: string; readonly toAt: string } | null;
  readonly tripFrom: string;
  readonly tripTo: string;
  readonly tripDays: number;
}

/**
 * Thời gian công tác theo đúng quy tắc khi tạo đơn: "từ ngày giờ đến ngày giờ" thì server tính số ngày theo ca (cả ca hoặc
 * nửa ca mỗi ngày, ngày nghỉ và ngày lễ không tính) và chặn khoảng sai khung ca; cách cũ nhận ngày và số ngày do client gửi.
 * Dùng chung cho tạo đơn và sửa / gửi lại đơn.
 */
export async function resolveTripWindow(
  db: Pick<PoolClient, 'query'>,
  tenantId: string,
  employeeId: string,
  body: {
    fromAt?: string | null;
    toAt?: string | null;
    fromDate?: string | null;
    toDate?: string | null;
    daysCount?: number | null;
  },
): Promise<TripWindow> {
  let tripAt: TripWindow['tripAt'] = null;
  let tripFrom: string;
  let tripTo: string;
  let tripDays: number | undefined | null;
  if (body.fromAt !== undefined || body.toAt !== undefined) {
    const { timezone, fromMs, toMs, result } = await resolveRequestTime(
      db as PoolClient,
      tenantId,
      employeeId,
      body.fromAt,
      body.toAt,
      'DAYS',
      'TRIP',
    );
    if (result.errors.length) throw new BadRequestException(result.errors.join(' '));
    const dates = calendarDatesOf(fromMs, toMs, timezone);
    tripAt = { fromAt: new Date(fromMs).toISOString(), toAt: new Date(toMs).toISOString() };
    tripFrom = dates[0];
    tripTo = dates[dates.length - 1];
    tripDays = result.totalDays;
  } else {
    tripFrom = requireDate(body.fromDate, 'fromDate');
    tripTo = requireDate(body.toDate, 'toDate');
    tripDays = body.daysCount;
  }
  const maxDays = (Date.parse(tripTo) - Date.parse(tripFrom)) / 86400000 + 1;
  if (
    maxDays < 1 ||
    maxDays > 366 ||
    typeof tripDays !== 'number' ||
    !Number.isFinite(tripDays) ||
    tripDays <= 0 ||
    tripDays > maxDays
  )
    throw new BadRequestException('Thời gian công tác không hợp lệ');
  return { tripAt, tripFrom, tripTo, tripDays };
}
