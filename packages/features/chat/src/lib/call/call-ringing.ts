'use client';

import { useEffect, useRef } from 'react';
import type { CallController } from './call-controller';

/** Hai lần nhặt liên tiếp cách nhau ít hơn ngần này thì bỏ lần sau (khởi động, nối lại realtime và hiện lại tab thường dồn vào cùng lúc). */
export const PICKUP_MIN_GAP_MS = 1_500;

/**
 * Nhặt cuộc gọi đang đổ chuông (`GET /api/realtime/v1/calls/ringing`) khi trang khởi động, khi realtime nối lại và khi tab hiện lại, để không lỡ
 * chuông lúc tab ngủ/mất socket. Cuộc nhặt được đi qua `controller.onIncoming`, nên theo đúng luật đổ chuông hiện có (`ringOn`, tab giành chuông, trợ lý).
 * `enabled = false` (cửa sổ cuộc gọi riêng: người dùng đang ở trong cuộc gọi, không đổ chuông) thì không làm gì.
 */
export function useRingingPickup(controller: CallController, enabled: boolean, connected: boolean | undefined, now: () => number = Date.now): void {
  const lastAt = useRef(Number.NEGATIVE_INFINITY);
  const run = useRef<() => void>(() => undefined);
  run.current = () => {
    if (!enabled) return;
    const at = now();
    if (at - lastAt.current < PICKUP_MIN_GAP_MS) return;
    lastAt.current = at;
    void controller.pickupRinging();
  };

  // Lúc khởi động và mỗi khi realtime nối lại (`connected` đổi thành true).
  useEffect(() => {
    run.current();
  }, [controller, enabled, connected]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') run.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled]);
}
