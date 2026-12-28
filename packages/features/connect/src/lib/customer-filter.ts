'use client';

import { useSyncExternalStore } from 'react';

/**
 * Bộ lọc của tab Khách hàng trong khung Tin nhắn (thay trang Khách hàng cũ `/customers`): Của tôi (mặc định, khách của mình), Chờ nhận (chưa ai nhận),
 * Tất cả (mọi khách mình được xem), Đã xong. Giữ trong phiên trang (mở lại trang về "Của tôi"); thành phần lọc và bộ nạp danh sách dùng chung.
 */
export type CustomerFilter = 'mine' | 'waiting' | 'all' | 'done';

export const CUSTOMER_FILTERS: ReadonlyArray<{ readonly key: CustomerFilter; readonly label: string }> = [
  { key: 'mine', label: 'Của tôi' },
  { key: 'waiting', label: 'Chờ nhận' },
  { key: 'all', label: 'Tất cả' },
  { key: 'done', label: 'Đã xong' },
];

/** Bộ lọc thấy được theo quyền: "Chờ nhận" và "Tất cả" chỉ cho người xem được hộp thư khách (`canView`), như trang cũ. */
export function visibleCustomerFilters(caps: { readonly canView?: boolean } | undefined): ReadonlyArray<{ readonly key: CustomerFilter; readonly label: string }> {
  return caps?.canView ? CUSTOMER_FILTERS : CUSTOMER_FILTERS.filter((f) => f.key === 'mine' || f.key === 'done');
}

/** Truy vấn API hộp thư cho một bộ lọc (khác "Của tôi": "Của tôi" dùng danh sách chat của mình). */
export function inboxQuery(filter: CustomerFilter): Record<string, string> {
  return filter === 'all' ? {} : { tab: filter };
}

let current: CustomerFilter = 'mine';
const listeners = new Set<() => void>();

export function getCustomerFilter(): CustomerFilter {
  return current;
}

export function setCustomerFilter(next: CustomerFilter): void {
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCustomerFilter(): CustomerFilter {
  return useSyncExternalStore(subscribe, getCustomerFilter, () => 'mine');
}

/** Chỉ cho kiểm thử. */
export function resetCustomerFilterForTest(): void {
  current = 'mine';
}
