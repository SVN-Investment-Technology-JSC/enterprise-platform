'use client';

import type { ComposerHandle } from '@enterprise-platform/feature-chat';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import mx from './message-actions.module.css';

/** Ký tự gợi mở bảng chọn đang gõ: "/" chèn mẫu trả lời nhanh (nhân viên), "#" gắn đơn/chứng từ (phần W4). */
export interface ComposerTriggerQuery {
  readonly char: string;
  /** Chữ gõ sau ký tự gợi mở (chưa có khoảng trắng). */
  readonly query: string;
  /** Vị trí ký tự gợi mở và con trỏ: đoạn `[start, end)` sẽ được thay khi chọn. */
  readonly start: number;
  readonly end: number;
}

/**
 * Tìm ký tự gợi mở ngay trước con trỏ: đứng đầu ô hoặc sau khoảng trắng/xuống dòng, từ đó tới con trỏ không có khoảng trắng và không quá `maxLength` ký tự.
 * "https://..." không mở bảng (dấu "/" đứng sau ":").
 */
export function findComposerTrigger(text: string, caret: number, chars: readonly string[], maxLength = 30): ComposerTriggerQuery | null {
  if (chars.length === 0) return null;
  const end = Math.min(Math.max(caret, 0), text.length);
  for (let i = end - 1; i >= 0 && end - i <= maxLength + 1; i -= 1) {
    const ch = text[i];
    if (/\s/.test(ch)) return null;
    if (chars.includes(ch)) {
      if (i === 0 || /\s/.test(text[i - 1])) return { char: ch, query: text.slice(i + 1, end), start: i, end };
      return null;
    }
  }
  return null;
}

/** Bảng chọn của một ký tự gợi mở. `bindKeys`: bảng đăng ký hàm xử lý phím (↑ ↓ Enter Tab), trả `true` khi đã dùng phím đó. */
export interface ComposerTrigger {
  readonly char: string;
  readonly render: (args: { readonly query: string; readonly insert: (text: string) => void; readonly close: () => void; readonly bindKeys: (handler: ((key: string) => boolean) | null) => void }) => ReactNode;
}

type Side = 'customer' | 'staff';
const registry: Record<Side, readonly ComposerTrigger[]> = { customer: [], staff: [] };
const listeners = new Set<() => void>();

/**
 * CHỖ CẮM cho phần khác (vd. W4 "#" gắn đơn) mà không phải sửa khung chat: đăng ký một bảng chọn cho ô soạn của một phía. Trả hàm gỡ.
 * Ký tự đã có bảng thì bảng đăng ký sau thay bảng trước.
 */
export function registerConnectComposerTrigger(side: Side, trigger: ComposerTrigger): () => void {
  registry[side] = [...registry[side].filter((t) => t.char !== trigger.char), trigger];
  listeners.forEach((listener) => listener());
  return () => {
    registry[side] = registry[side].filter((t) => t !== trigger);
    listeners.forEach((listener) => listener());
  };
}

function useRegistered(side: Side): readonly ComposerTrigger[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => registry[side],
    () => registry[side],
  );
}

/**
 * Vỏ bọc ô soạn (`Composer` của chat nội bộ) bắt "/" và "#": nghe sự kiện gõ của ô (nổi bọt từ `textarea`), mở bảng chọn phía trên ô soạn, chặn ↑ ↓ Enter Tab Esc
 * khi bảng đang mở (Enter không gửi tin), chọn xong thì thay đoạn đã gõ qua `ComposerHandle.replaceText`. Không có bảng nào thì chỉ là một thẻ div.
 */
export function ComposerTriggerZone({ side, composer, triggers = [], children }: { side: Side; composer: RefObject<ComposerHandle | null>; triggers?: readonly ComposerTrigger[]; children: ReactNode }) {
  const registered = useRegistered(side);
  const all = useMemo(() => {
    const byChar = new Map<string, ComposerTrigger>();
    for (const trigger of [...triggers, ...registered]) byChar.set(trigger.char, trigger);
    return [...byChar.values()];
  }, [triggers, registered]);
  const chars = useMemo(() => all.map((t) => t.char), [all]);
  const [active, setActive] = useState<ComposerTriggerQuery | null>(null);
  /** Bảng vừa bị đóng bằng Esc/bấm ngoài: giữ đóng khi người dùng gõ TIẾP cùng chữ đó; xoá bớt về ký tự khác hay gõ lại ký tự gợi mở thì mở lại. */
  const dismissed = useRef<ComposerTriggerQuery | null>(null);
  const keys = useRef<((key: string) => boolean) | null>(null);
  const zone = useRef<HTMLDivElement>(null);

  const detect = useCallback(
    (target: EventTarget | null) => {
      if (!(target instanceof HTMLTextAreaElement)) return;
      const found = findComposerTrigger(target.value, target.selectionStart ?? target.value.length, chars);
      const was = dismissed.current;
      if (found && was && was.start === found.start && was.char === found.char && found.query.length > 0 && found.query.startsWith(was.query)) {
        setActive(null);
        return;
      }
      dismissed.current = null;
      setActive(found);
    },
    [chars],
  );
  const close = useCallback(() => {
    setActive((current) => {
      if (current) dismissed.current = current;
      return null;
    });
    keys.current = null;
  }, []);
  // Rời ô soạn (bấm ra ngoài vùng) thì đóng bảng.
  useEffect(() => {
    if (!active) return undefined;
    const onDown = (event: MouseEvent) => {
      if (zone.current && event.target instanceof Node && !zone.current.contains(event.target)) close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [active, close]);

  const trigger = active ? all.find((t) => t.char === active.char) : undefined;
  const insert = useCallback(
    (text: string) => {
      if (!active) return;
      composer.current?.replaceText(active.start, active.end, text);
      keys.current = null;
      setActive(null);
    },
    [active, composer],
  );
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!active || !trigger || !(event.target instanceof HTMLTextAreaElement) || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(event.key) && !event.shiftKey && keys.current?.(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  if (all.length === 0) return <div className={mx.triggerZone}>{children}</div>;
  return (
    <div
      ref={zone}
      className={mx.triggerZone}
      onInput={(event) => detect(event.target)}
      onKeyUp={(event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) detect(event.target);
      }}
      onClick={(event) => detect(event.target)}
      onKeyDownCapture={onKeyDownCapture}
    >
      {active && trigger ? trigger.render({ query: active.query, insert, close, bindKeys: (handler) => { keys.current = handler; } }) : null}
      {children}
    </div>
  );
}
