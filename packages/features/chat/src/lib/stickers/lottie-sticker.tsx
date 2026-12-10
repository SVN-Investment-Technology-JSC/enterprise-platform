'use client';

import { chatStickerEmoji } from '@enterprise-platform/contracts-chat';
import { useEffect, useRef, useState } from 'react';
import styles from '../emoji-sticker.module.scss';
import { loadLottiePlayer, loadStickerJson, type LottieAnimation } from './lottie-loader';

/** Số lần phát liên tiếp của một nhãn dán trong luồng tin rồi dừng ở dáng nghỉ. */
export const STICKER_LOOPS = 3;
/** Dáng nghỉ: khung hình đầu của hoạt ảnh (bộ Noto bắt đầu ở dáng trung tính). */
const REST_FRAME = 0;

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface LottieStickerProps {
  readonly id: string;
  /** Cạnh (px); vắng thì kích thước do CSS của nơi dùng đặt (lớp `className`). */
  readonly size?: number;
  /**
   * `loops`: phát vài lần khi vào khung nhìn rồi dừng (bấm để phát lại). `hover`: chỉ phát khi rê chuột/lấy tiêu điểm. `still`: không phát.
   */
  readonly mode?: 'loops' | 'hover' | 'still';
  /** Đang rê chuột/lấy tiêu điểm vào ô chứa (chế độ `hover`). */
  readonly active?: boolean;
  readonly className?: string;
}

/**
 * Hiện một nhãn dán Lottie. Chỉ tải và dựng hoạt ảnh khi ô nằm trong (hoặc sát) khung nhìn, rời khung thì huỷ để luồng tin dài vẫn nhẹ;
 * khi chưa tải xong hoặc tải lỗi thì hiện emoji tương ứng. Tôn trọng `prefers-reduced-motion` (chỉ hiện dáng nghỉ).
 */
export function LottieSticker({ id, size, mode = 'loops', active = false, className }: LottieStickerProps) {
  const host = useRef<HTMLSpanElement>(null);
  const animation = useRef<LottieAnimation | null>(null);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const reduced = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const activeRef = useRef(active);
  activeRef.current = active;

  // Vào/ra khung nhìn.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => setVisible(entries.some((entry) => entry.isIntersecting)), { rootMargin: '160px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Dựng hoạt ảnh khi vào khung nhìn, huỷ khi rời.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let item: LottieAnimation | null = null;
    reduced.current = prefersReducedMotion();
    void Promise.all([loadStickerJson(id), loadLottiePlayer().catch(() => null)]).then(([json, player]) => {
      if (cancelled || !host.current) return;
      if (!json || !player) {
        setFailed(true);
        return;
      }
      try {
        item = player.loadAnimation({
          container: host.current,
          renderer: 'svg',
          loop: modeRef.current === 'loops' ? STICKER_LOOPS - 1 : true,
          autoplay: false,
          // Mỗi nơi parse bản riêng vì lottie-web có thể sửa dữ liệu hoạt ảnh.
          animationData: JSON.parse(json),
          rendererSettings: { preserveAspectRatio: 'xMidYMid meet', progressiveLoad: true },
        });
        animation.current = item;
        const rest = () => item?.goToAndStop(REST_FRAME, true);
        item.addEventListener('complete', rest);
        if (reduced.current || modeRef.current === 'still' || (modeRef.current === 'hover' && !activeRef.current)) rest();
        else item.play();
        setReady(true);
        setFailed(false);
      } catch {
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
      animation.current = null;
      item?.destroy();
      setReady(false);
    };
  }, [visible, id]);

  // Chế độ rê chuột: phát khi đang chọn, về dáng nghỉ khi thôi.
  useEffect(() => {
    const item = animation.current;
    if (!item || !ready || mode !== 'hover' || reduced.current) return;
    if (active) item.play();
    else item.goToAndStop(REST_FRAME, true);
  }, [active, ready, mode]);

  const replay = () => {
    const item = animation.current;
    if (!item || reduced.current || mode !== 'loops') return;
    item.goToAndStop(0, true);
    item.play();
  };

  return (
    <span
      ref={host}
      className={`${styles.lottie}${className ? ` ${className}` : ''}`}
      style={size === undefined ? undefined : { width: size, height: size }}
      data-sticker={id}
      data-state={ready ? 'ready' : failed ? 'fallback' : 'loading'}
      aria-hidden="true"
      onClick={mode === 'loops' ? replay : undefined}
    >
      {ready ? null : <span className={styles.lottieFallback}>{chatStickerEmoji(id)}</span>}
    </span>
  );
}
