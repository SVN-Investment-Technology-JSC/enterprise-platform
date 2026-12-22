'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** `rest`: vạch nhỏ sát đỉnh màn hình; `greet`: viên thuốc chào khi vào trang; `ask`: thẻ có ô nhập yêu cầu. */
export type AskIslandMode = 'rest' | 'greet' | 'ask';

/** Cùng nhịp với Trợ lý bên savinatestinghub: rảnh tay 2 giây thì chào, 15 giây không ai bấm thì thu lại. */
const IDLE_BEFORE_GREET_MS = 2000;
export const GREET_MS = 15_000;
const CHECK_MS = 500;

/** Các trang đã chào, tính từ lúc tải trang: đi qua lại giữa các mục không bị chào lại. */
const greetedPages = new Set<string>();

/** Mục đang mở. Phân hệ đổi mục bằng hash, phần sau `/` hoặc `?` của hash là chi tiết trong cùng mục. */
function currentPageKey(): string {
  return window.location.pathname + (window.location.hash.split(/[/?]/, 1)[0] ?? '');
}

function hasOpenDialog(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

export interface AskIsland {
  readonly mode: AskIslandMode;
  readonly open: () => void;
  readonly close: () => void;
}

/**
 * Trạng thái chờ của viên thuốc khi không có phiên nào chạy.
 *
 * @param available có nhận yêu cầu mới ngay trên trang được không (Trợ lý thao tác màn hình bật, ngăn chat đang đóng).
 * @param busy đang chạy hoặc đang hiện kết quả: trang mà Trợ lý vừa mở thì thôi chào.
 */
export function useAskIsland(available: boolean, busy: boolean): AskIsland {
  const [mode, setMode] = useState<AskIslandMode>('rest');
  if (!available && mode !== 'rest') setMode('rest');

  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    if (!available) return;
    let page = currentPageKey();
    let activeAt = Date.now();
    const onActivity = () => {
      activeAt = Date.now();
    };
    const check = () => {
      const now = currentPageKey();
      if (now !== page || document.visibilityState === 'hidden') {
        page = now;
        activeAt = Date.now();
      }
      if (busyRef.current) {
        greetedPages.add(page);
        return;
      }
      if (hasOpenDialog()) {
        setMode((current) => (current === 'greet' ? 'rest' : current));
        return;
      }
      if (greetedPages.has(page) || Date.now() - activeAt < IDLE_BEFORE_GREET_MS) return;
      greetedPages.add(page);
      setMode((current) => (current === 'rest' ? 'greet' : current));
    };
    const events = ['pointerdown', 'keydown', 'scroll'] as const;
    for (const name of events) document.addEventListener(name, onActivity, { capture: true, passive: true });
    const timer = setInterval(check, CHECK_MS);
    return () => {
      clearInterval(timer);
      for (const name of events) document.removeEventListener(name, onActivity, { capture: true });
    };
  }, [available]);

  const open = useCallback(() => setMode('ask'), []);
  const close = useCallback(() => setMode('rest'), []);
  return { mode, open, close };
}

/** Chỉ dùng cho kiểm thử. */
export function resetGreetedPages(): void {
  greetedPages.clear();
}
