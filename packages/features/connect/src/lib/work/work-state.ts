'use client';

import type { ConnectWorkCapabilities } from '@enterprise-platform/contracts-connect';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { workApi, type WorkApi } from './work-api';

/** Quyền "Biến thành…" đọc một lần mỗi phút cho cả trang (khung chat, cột thông tin, Hub dùng chung). Không có quyền/lỗi → null (ẩn hết). */
let caches = new WeakMap<WorkApi, { at: number; value: Promise<ConnectWorkCapabilities | null> }>();
const TTL_MS = 60_000;

export function loadWorkCapabilities(api: WorkApi = workApi, force = false): Promise<ConnectWorkCapabilities | null> {
  const cached = caches.get(api);
  if (!force && cached && Date.now() - cached.at < TTL_MS) return cached.value;
  // Bọc trong Promise: lỗi đồng bộ (thiếu fetch, môi trường thử) cũng chỉ thành "không có quyền".
  const value = Promise.resolve().then(() => api.capabilities()).then((caps) => (caps?.enabled ? caps : null)).catch(() => null);
  caches.set(api, { at: Date.now(), value });
  return value;
}

/** Chỉ để kiểm thử. */
export function resetWorkCapabilities(): void {
  caches = new WeakMap();
}

export function useWorkCapabilities(api: WorkApi = workApi): ConnectWorkCapabilities | null {
  const [caps, setCaps] = useState<ConnectWorkCapabilities | null>(null);
  useEffect(() => {
    let alive = true;
    void loadWorkCapabilities(api).then((value) => {
      if (alive) setCaps(value);
    });
    return () => {
      alive = false;
    };
  }, [api]);
  return caps;
}

/** Phiên bản danh sách liên kết: tăng mỗi khi vừa tạo bản ghi từ chat (chip dưới tin, Hub, mục Ticket tự tải lại). */
let version = 0;
const listeners = new Set<() => void>();

export function notifyWorkLinksChanged(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function useWorkLinksVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => 0,
  );
}
