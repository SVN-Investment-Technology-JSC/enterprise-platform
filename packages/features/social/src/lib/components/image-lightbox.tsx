'use client';

import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from 'lucide-react';
import { useEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import styles from '../social.module.scss';

export interface LightboxImage {
  readonly key: string;
  readonly url: string;
  readonly alt: string;
  /** Tên tệp khi tải xuống; bỏ trống thì trình duyệt tự đặt. */
  readonly fileName?: string;
}

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Hành vi chung của mọi hộp xem toàn màn hình: khoá cuộn nền, dồn focus vào hộp (nút Đóng), giữ Tab trong hộp
 * và trả focus về phần tử đã mở nó khi đóng.
 */
export function useLightboxModal(rootRef: RefObject<HTMLElement | null>, initialFocus: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    initialFocus.current?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const root = rootRef.current;
      if (!root) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) {
        event.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (!root.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
    // Chỉ chạy khi mở/đóng hộp.
  }, []);
}

export interface ImageLightboxProps {
  readonly images: readonly LightboxImage[];
  readonly index: number;
  readonly onIndex: (next: number) => void;
  readonly onClose: () => void;
}

/**
 * Hộp xem ảnh dùng chung (popup ngay trong trang): nền tối, ảnh vừa khung, Esc / bấm nền / nút X để đóng,
 * ←/→ và hai nút chuyển ảnh kèm "2/5" khi có nhiều ảnh, nút "Mở ở tab mới" và "Tải xuống".
 */
export function ImageLightbox({ images, index, onIndex, onClose }: ImageLightboxProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useLightboxModal(rootRef, closeRef);
  const count = images.length;
  const current = images[index];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (count > 1 && event.key === 'ArrowLeft') onIndex((index - 1 + count) % count);
      else if (count > 1 && event.key === 'ArrowRight') onIndex((index + 1) % count);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, count, onIndex, onClose]);

  if (!current) return null;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return createPortal(
    <div
      ref={rootRef}
      className={styles.viewer}
      role="dialog"
      aria-modal="true"
      aria-label="Xem ảnh"
      onMouseDown={onClose}
      onClick={stop}
    >
      <div className={styles.viewerTools} onMouseDown={stop}>
        <a
          className={styles.viewerTool}
          href={current.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Mở ảnh ở tab mới"
          title="Mở ở tab mới"
        >
          <ExternalLink size={18} />
        </a>
        <a
          className={styles.viewerTool}
          href={current.url}
          download={current.fileName ?? ''}
          rel="noopener noreferrer"
          aria-label="Tải ảnh xuống"
          title="Tải xuống"
        >
          <Download size={18} />
        </a>
        <button ref={closeRef} type="button" className={styles.viewerTool} aria-label="Đóng" title="Đóng" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {count > 1 ? (
        <button
          type="button"
          className={`${styles.viewerNav} ${styles.viewerPrev}`}
          aria-label="Ảnh trước"
          onMouseDown={stop}
          onClick={() => onIndex((index - 1 + count) % count)}
        >
          <ChevronLeft size={24} />
        </button>
      ) : null}
      <img key={current.key} className={styles.viewerImage} src={current.url} alt={current.alt} onMouseDown={stop} />
      {count > 1 ? (
        <button
          type="button"
          className={`${styles.viewerNav} ${styles.viewerNext}`}
          aria-label="Ảnh sau"
          onMouseDown={stop}
          onClick={() => onIndex((index + 1) % count)}
        >
          <ChevronRight size={24} />
        </button>
      ) : null}
      {count > 1 ? (
        <span className={styles.viewerCounter} aria-live="polite" onMouseDown={stop}>
          {index + 1}/{count}
        </span>
      ) : null}
    </div>,
    document.body,
  );
}

/** Hộp xem một ảnh (ảnh đại diện, ảnh bìa...). */
export function SingleImageLightbox({ image, onClose }: { readonly image: LightboxImage; readonly onClose: () => void }) {
  return <ImageLightbox images={[image]} index={0} onIndex={() => undefined} onClose={onClose} />;
}
