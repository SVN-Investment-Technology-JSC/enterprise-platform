'use client';

import type { CalendarDispatch, CalendarFleet, CalendarItem, CalendarItemsQuery, CalendarPendingItem, CalendarRoomBooking } from '@enterprise-platform/contracts-calendar';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CalendarApi } from './calendar-api';

export interface Loaded<T> {
  readonly data: readonly T[];
  readonly loading: boolean;
  readonly error: string;
  readonly reload: () => void;
}

/** Nạp danh sách theo `key` (đổi khoá thì nạp lại). Kết quả đến muộn của lần nạp cũ bị bỏ; dữ liệu cũ giữ nguyên khi đang nạp. */
function useLoaded<T>(enabled: boolean, key: string, load: () => Promise<readonly T[]>): Loaded<T> {
  const [data, setData] = useState<readonly T[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    loadRef
      .current()
      .then((rows) => active && setData(rows))
      .catch((cause) => active && setError(cause instanceof Error ? cause.message : 'Không tải được dữ liệu.'))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
    // `key` thay cho các tham số của `load`.
  }, [enabled, key, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { data, loading, error, reload };
}

export function useCalendarItems(api: CalendarApi, enabled: boolean, query: CalendarItemsQuery): Loaded<CalendarItem> {
  const key = JSON.stringify([query.from, query.to, query.userIds, query.sources, query.typeIds]);
  return useLoaded(enabled, key, async () => (await api.items(query)).items);
}

/** Đơn chờ duyệt cho cột cạnh lịch: cùng khoảng, người xem và nguồn với lưới (không có loại lịch, loại này chỉ áp cho lịch EVENT). */
export function useCalendarPending(api: CalendarApi, enabled: boolean, query: Omit<CalendarItemsQuery, 'typeIds'>): Loaded<CalendarPendingItem> {
  const key = JSON.stringify([query.from, query.to, query.userIds, query.sources]);
  return useLoaded(enabled, key, async () => (await api.pending(query)).items);
}

export function useRoomBookings(api: CalendarApi, enabled: boolean, from: string, to: string, roomIds: readonly string[]): Loaded<CalendarRoomBooking> {
  const key = JSON.stringify([from, to, roomIds]);
  return useLoaded(enabled, key, async () => (await api.roomBookings(from, to, roomIds)).bookings);
}

export function useDispatches(api: CalendarApi, enabled: boolean, from: string, to: string, vehicleIds: readonly string[]): Loaded<CalendarDispatch> {
  const key = JSON.stringify([from, to, vehicleIds]);
  return useLoaded(enabled, key, async () => (await api.dispatches(from, to, vehicleIds)).dispatches);
}

const NO_FLEET: CalendarFleet = { vehicles: [], drivers: [] };

/** Danh mục xe và tài xế; nạp khi mở tab Điều xe (và nạp lại khi `reload`, sau khi sửa cấu hình). */
export function useFleet(api: CalendarApi, enabled: boolean): { readonly fleet: CalendarFleet; readonly error: string; readonly reload: () => void } {
  const loaded = useLoaded(enabled, 'fleet', async () => [await api.fleet()]);
  return { fleet: loaded.data[0] ?? NO_FLEET, error: loaded.error, reload: loaded.reload };
}
