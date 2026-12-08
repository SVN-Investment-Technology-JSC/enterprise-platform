'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './chat.module.scss';

/** Bề rộng cột danh sách khi chưa kéo lần nào, và khoảng cho phép (điểm ảnh CSS). */
export const LIST_WIDTH_DEFAULT = 300;
export const LIST_WIDTH_MIN = 200;
export const LIST_WIDTH_MAX = 560;
/** Cuộc chat bên phải luôn còn ít nhất chừng này. */
const THREAD_MIN = 280;
const STORAGE_KEY = 'ep.chat.listWidth';

/** Kẹp bề rộng cột danh sách theo khoảng cho phép và bề rộng phần thân (`body`, 0 = chưa biết). */
export function clampListWidth(width: number, body = 0): number {
  const max = body > 0 ? Math.min(LIST_WIDTH_MAX, body - THREAD_MIN) : LIST_WIDTH_MAX;
  return Math.round(Math.max(LIST_WIDTH_MIN, Math.min(max, Number.isFinite(width) ? width : LIST_WIDTH_DEFAULT)));
}

function readSaved(fallback: number): number {
  try {
    const raw = Number(window.localStorage.getItem(STORAGE_KEY));
    return raw > 0 ? clampListWidth(raw) : fallback;
  } catch {
    return fallback;
  }
}

function save(width: number) {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(width));
  } catch {
    // Không lưu được (chế độ riêng tư...): lần sau về mặc định.
  }
}

/** Bề rộng cột danh sách của khung chat dạng trang (nhớ giữa các lần mở trên máy này). */
export function useListWidth(fallback: number = LIST_WIDTH_DEFAULT) {
  const [width, setWidth] = useState(fallback);
  useEffect(() => setWidth(readSaved(fallback)), [fallback]);
  return [width, setWidth] as const;
}

/**
 * Thanh kéo giữa cột danh sách và cuộc chat (khung chat dạng trang, đủ rộng cho hai cột): kéo chuột hoặc mũi tên trái/phải để đổi
 * bề rộng cột danh sách; thả thì nhớ. Nằm ở mép phải cột danh sách, trong phần thân (`position: relative`).
 */
export function ListResizer({ width, onChange, defaultWidth = LIST_WIDTH_DEFAULT }: { readonly width: number; readonly onChange: (width: number) => void; readonly defaultWidth?: number }) {
  const drag = useRef<{ startX: number; startW: number; body: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const bodyWidth = (element: HTMLElement) => element.parentElement?.getBoundingClientRect().width ?? 0;

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      drag.current = { startX: event.clientX, startW: width, body: bodyWidth(event.currentTarget) };
      setDragging(true);
    },
    [width],
  );
  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const state = drag.current;
      if (!state) return;
      onChange(clampListWidth(state.startW + event.clientX - state.startX, state.body));
    },
    [onChange],
  );
  const onPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const state = drag.current;
      if (!state) return;
      drag.current = null;
      setDragging(false);
      const next = clampListWidth(state.startW + event.clientX - state.startX, state.body);
      onChange(next);
      save(next);
    },
    [onChange],
  );
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0;
      if (!step) return;
      event.preventDefault();
      const next = clampListWidth(width + step, bodyWidth(event.currentTarget));
      onChange(next);
      save(next);
    },
    [onChange, width],
  );

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Kéo để đổi bề rộng danh sách"
      aria-valuenow={width}
      aria-valuemin={LIST_WIDTH_MIN}
      aria-valuemax={LIST_WIDTH_MAX}
      tabIndex={0}
      title="Kéo để đổi bề rộng danh sách (bấm đúp: về mặc định)"
      className={dragging ? `${styles.listResizer} ${styles.listResizerActive}` : styles.listResizer}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onDoubleClick={() => {
        // Bấm đúp: về bề rộng mặc định.
        onChange(defaultWidth);
        try {
          window.localStorage.removeItem(STORAGE_KEY);
        } catch {
          // Không xoá được: lần sau vẫn dùng bề rộng đã lưu.
        }
      }}
    />
  );
}
