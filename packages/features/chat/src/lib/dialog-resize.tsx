'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import styles from './chat.module.scss';

/**
 * Hộp thoại kéo đổi kích thước (dùng cho "Họp trực tuyến"): tay nắm ở cạnh trái/phải, cạnh dưới và hai góc dưới; kéo bằng chuột hoặc cảm
 * ứng (pointer events + bắt con trỏ). Hộp nằm giữa màn hình nên một cạnh đi đúng theo tay (đổi kích thước gấp đôi độ dời). Giới hạn trong
 * khung nhìn, nhớ kích thước (localStorage, lỗi bộ nhớ thì bỏ qua). Màn hẹp (< 600px) không bật: hộp giữ cỡ mặc định theo CSS.
 */

export const DIALOG_RESIZE_MIN = { width: 560, height: 420 } as const;
/** Lề tối thiểu giữa hộp và mép khung nhìn (khớp `padding` của lớp phủ). */
export const DIALOG_RESIZE_MARGIN = 16;
export const DIALOG_RESIZE_QUERY = '(min-width: 600px)';

export interface DialogSize {
  readonly width: number;
  readonly height: number;
}

type Edge = 'w' | 'e' | 's' | 'sw' | 'se';

/** Giữ kích thước trong [nhỏ nhất, khung nhìn − lề]; khung nhìn nhỏ hơn mức nhỏ nhất thì lấy khung nhìn. */
export function clampDialogSize(size: DialogSize, viewport: DialogSize): DialogSize {
  const maxWidth = Math.max(0, viewport.width - 2 * DIALOG_RESIZE_MARGIN);
  const maxHeight = Math.max(0, viewport.height - 2 * DIALOG_RESIZE_MARGIN);
  const width = Math.min(maxWidth, Math.max(DIALOG_RESIZE_MIN.width, size.width));
  const height = Math.min(maxHeight, Math.max(DIALOG_RESIZE_MIN.height, size.height));
  return { width: Math.round(width), height: Math.round(height) };
}

/** Kích thước mới khi kéo cạnh `edge` một đoạn (dx, dy) từ kích thước ban đầu (hộp nằm giữa: nhân đôi). */
export function resizeBy(start: DialogSize, edge: Edge, dx: number, dy: number): DialogSize {
  const width = edge.includes('e') ? start.width + 2 * dx : edge.includes('w') ? start.width - 2 * dx : start.width;
  const height = edge.includes('s') ? start.height + 2 * dy : start.height;
  return { width, height };
}

export function readDialogSize(key: string): DialogSize | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<DialogSize>;
    return typeof value.width === 'number' && typeof value.height === 'number' && Number.isFinite(value.width) && Number.isFinite(value.height)
      ? { width: value.width, height: value.height }
      : null;
  } catch {
    return null;
  }
}

function writeDialogSize(key: string, size: DialogSize | null): void {
  try {
    if (size) window.localStorage.setItem(key, JSON.stringify(size));
    else window.localStorage.removeItem(key);
  } catch {
    // Bộ nhớ trình duyệt bị chặn: chỉ không nhớ được cho lần sau.
  }
}

const viewport = (): DialogSize => ({ width: window.innerWidth, height: window.innerHeight });

function useWideEnough(enabled: boolean): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia(DIALOG_RESIZE_QUERY);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [enabled]);
  return enabled && wide;
}

const EDGES: readonly { readonly edge: Edge; readonly label: string; readonly className: string }[] = [
  { edge: 'w', label: 'Kéo để đổi bề ngang', className: styles.resizeW ?? '' },
  { edge: 'e', label: 'Kéo để đổi bề ngang', className: styles.resizeE ?? '' },
  { edge: 's', label: 'Kéo để đổi chiều cao', className: styles.resizeS ?? '' },
  { edge: 'sw', label: 'Kéo để đổi kích thước', className: styles.resizeSW ?? '' },
  { edge: 'se', label: 'Kéo để đổi kích thước', className: styles.resizeSE ?? '' },
];

/**
 * Trả về `ref` gắn vào khung hộp, `style` (kích thước đã chọn) và các tay nắm. `key` vắng thì không bật (mọi hộp khác giữ nguyên).
 * Bấm đúp tay nắm: về cỡ mặc định.
 */
export function useDialogResize(key: string | undefined): {
  readonly ref: React.RefObject<HTMLDivElement | null>;
  readonly style: CSSProperties | undefined;
  readonly handles: ReactNode;
  readonly resizing: boolean;
} {
  const enabled = useWideEnough(Boolean(key));
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<DialogSize | null>(null);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (!enabled || !key) return undefined;
    const saved = readDialogSize(key);
    setSize(saved ? clampDialogSize(saved, viewport()) : null);
    const onResize = () => setSize((current) => (current ? clampDialogSize(current, viewport()) : current));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled, key]);

  const start = useCallback(
    (edge: Edge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!key || !ref.current || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = ref.current.getBoundingClientRect();
      const from: DialogSize = { width: rect.width, height: rect.height };
      const handle = event.currentTarget;
      const pointerId = event.pointerId;
      const sx = event.clientX;
      const sy = event.clientY;
      let last: DialogSize | null = null;
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // Trình duyệt không hỗ trợ bắt con trỏ: vẫn kéo được trong phạm vi tay nắm/cửa sổ.
      }
      setResizing(true);
      const move = (next: PointerEvent) => {
        if (next.pointerId !== pointerId) return;
        last = clampDialogSize(resizeBy(from, edge, next.clientX - sx, next.clientY - sy), viewport());
        setSize(last);
      };
      const end = (next: PointerEvent) => {
        if (next.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        setResizing(false);
        if (last) writeDialogSize(key, last);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    },
    [key],
  );

  const reset = useCallback(() => {
    if (!key) return;
    setSize(null);
    writeDialogSize(key, null);
  }, [key]);

  if (!enabled) return { ref, style: undefined, handles: null, resizing: false };
  const style: CSSProperties | undefined = size ? { width: size.width, height: size.height, maxWidth: 'none', maxHeight: 'none' } : undefined;
  const handles = EDGES.map(({ edge, label, className }) => (
    <div
      key={edge}
      className={`${styles.resizeHandle} ${className}`}
      role="separator"
      aria-orientation={edge === 's' ? 'horizontal' : 'vertical'}
      aria-label={label}
      title={`${label} (bấm đúp: về cỡ mặc định)`}
      data-resize={edge}
      onPointerDown={start(edge)}
      onDoubleClick={reset}
    />
  ));
  return { ref, style, handles, resizing };
}
