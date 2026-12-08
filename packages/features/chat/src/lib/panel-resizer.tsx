'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './chat.module.scss';

/** Cỡ tối thiểu của khung chat nổi (điểm ảnh CSS): đủ chỗ cho cột danh sách 300px và cuộc chat bên cạnh. */
export const PANEL_MIN_WIDTH = 600;
export const PANEL_MIN_HEIGHT = 420;
/** Khung nổi neo mép phải/đáy: chừa lề phải 16px+16px và lề dưới 88px (biểu tượng chat) + 8px trên cùng (xem `.panel`). */
const MARGIN_X = 32;
const MARGIN_Y = 96;
const STORAGE_KEY = 'ep.chat.panelSize';
const KEY_STEP = 24;

export interface PanelSize {
  readonly w: number;
  readonly h: number;
}

/** Kẹp cỡ khung theo khoảng cho phép và cỡ cửa sổ trình duyệt (khung không bao giờ tràn ra ngoài màn hình). */
export function clampPanelSize(size: PanelSize, viewport: PanelSize): PanelSize {
  const maxW = Math.max(PANEL_MIN_WIDTH, viewport.w - MARGIN_X);
  const maxH = Math.max(PANEL_MIN_HEIGHT, viewport.h - MARGIN_Y);
  const fix = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, Number.isFinite(value) ? value : min)));
  return { w: fix(size.w, PANEL_MIN_WIDTH, maxW), h: fix(size.h, PANEL_MIN_HEIGHT, maxH) };
}

function viewportSize(): PanelSize {
  return { w: window.innerWidth, h: window.innerHeight };
}

function readSaved(): PanelSize | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<PanelSize> | null;
    if (!parsed || !(parsed.w! > 0) || !(parsed.h! > 0)) return null;
    return clampPanelSize({ w: parsed.w as number, h: parsed.h as number }, viewportSize());
  } catch {
    return null;
  }
}

function save(size: PanelSize | null) {
  try {
    if (size) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(size));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Không lưu được (chế độ riêng tư...): lần sau về cỡ mặc định.
  }
}

/** Cỡ do người dùng kéo cho khung chat nổi (`null` = cỡ mặc định); nhớ giữa các lần mở trên máy này. */
export function usePanelSize() {
  const [size, setSize] = useState<PanelSize | null>(null);
  useEffect(() => setSize(readSaved()), []);
  return [size, setSize] as const;
}

type Edge = 'left' | 'top' | 'corner';

const LABELS: Record<Edge, string> = {
  left: 'Kéo để đổi bề rộng khung chat',
  top: 'Kéo để đổi chiều cao khung chat',
  corner: 'Kéo để đổi cỡ khung chat',
};

/**
 * Tay nắm đổi cỡ khung chat nổi: mép trái (bề rộng), mép trên (chiều cao) và góc trên-trái (cả hai). Khung neo ở góc dưới-phải nên
 * kéo sang trái/lên trên thì khung rộng/cao ra. Thả thì nhớ cỡ; bấm đúp để về cỡ mặc định; mũi tên trái/phải/lên/xuống cũng đổi cỡ.
 * Đặt bên trong khung (`position: fixed`), ẩn khi khung đang phóng to hay ở màn hẹp (xem `.panelHandle`).
 */
export function PanelResizer({ onChange }: { readonly onChange: (size: PanelSize | null) => void }) {
  const drag = useRef<{ edge: Edge; x: number; y: number; start: PanelSize } | null>(null);
  const [active, setActive] = useState<Edge | null>(null);
  const startOf = (element: HTMLElement): PanelSize => {
    const rect = element.parentElement?.getBoundingClientRect();
    return { w: rect?.width ?? 0, h: rect?.height ?? 0 };
  };
  const next = (edge: Edge, state: NonNullable<typeof drag.current>, x: number, y: number) =>
    clampPanelSize(
      {
        w: edge === 'top' ? state.start.w : state.start.w + (state.x - x),
        h: edge === 'left' ? state.start.h : state.start.h + (state.y - y),
      },
      viewportSize(),
    );

  const down = (edge: Edge) => (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { edge, x: event.clientX, y: event.clientY, start: startOf(event.currentTarget) };
    setActive(edge);
  };
  const move = (edge: Edge) => (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (state?.edge === edge) onChange(next(edge, state, event.clientX, event.clientY));
  };
  const up = (edge: Edge) => (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (state?.edge !== edge) return;
    drag.current = null;
    setActive(null);
    const size = next(edge, state, event.clientX, event.clientY);
    onChange(size);
    save(size);
  };
  const key = (edge: Edge) => (event: KeyboardEvent<HTMLDivElement>) => {
    const grow = event.key === 'ArrowLeft' && edge !== 'top' ? KEY_STEP : event.key === 'ArrowRight' && edge !== 'top' ? -KEY_STEP : 0;
    const taller = event.key === 'ArrowUp' && edge !== 'left' ? KEY_STEP : event.key === 'ArrowDown' && edge !== 'left' ? -KEY_STEP : 0;
    if (!grow && !taller) return;
    event.preventDefault();
    const start = startOf(event.currentTarget);
    const size = clampPanelSize({ w: start.w + grow, h: start.h + taller }, viewportSize());
    onChange(size);
    save(size);
  };
  const reset = useCallback(() => {
    onChange(null);
    save(null);
  }, [onChange]);

  return (
    <>
      {(['left', 'top', 'corner'] as const).map((edge) => (
        <div
          key={edge}
          role="separator"
          aria-orientation={edge === 'top' ? 'horizontal' : 'vertical'}
          aria-label={LABELS[edge]}
          tabIndex={0}
          title={`${LABELS[edge]} (bấm đúp để về cỡ mặc định)`}
          className={[styles.panelHandle, styles[`panelHandle${edge === 'left' ? 'Left' : edge === 'top' ? 'Top' : 'Corner'}`], active === edge ? styles.panelHandleActive : ''].filter(Boolean).join(' ')}
          onPointerDown={down(edge)}
          onPointerMove={move(edge)}
          onPointerUp={up(edge)}
          onPointerCancel={up(edge)}
          onKeyDown={key(edge)}
          onDoubleClick={reset}
        />
      ))}
    </>
  );
}
