'use client';

import { ExternalLink, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './connect.module.css';

/**
 * Hộp xem ảnh toàn màn hình cho ảnh trong chat Connect (phía nhân viên, khách và khung "Tệp đã gửi").
 * Bấm ra ngoài ảnh hoặc nhấn Esc là đóng; bấm vào ảnh để phóng to/thu nhỏ; khoá cuộn nền và trả focus về nơi đã mở.
 */
export function ImageViewer({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
    // Chỉ chạy khi mở/đóng hộp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className={styles.viewer} role="dialog" aria-modal="true" aria-label={`Xem ảnh ${name}`} onClick={onClose}>
      <div className={styles.viewerBar} onClick={(event) => event.stopPropagation()}>
        <span className={styles.viewerName} title={name}>{name}</span>
        <button type="button" className={styles.viewerBtn} onClick={() => setZoomed((value) => !value)} aria-label={zoomed ? 'Thu nhỏ' : 'Phóng to'} title={zoomed ? 'Thu nhỏ' : 'Phóng to'}>
          {zoomed ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
        </button>
        <a className={styles.viewerBtn} href={url} target="_blank" rel="noopener noreferrer" aria-label="Mở ở tab mới" title="Mở ở tab mới">
          <ExternalLink size={18} />
        </a>
        <button ref={closeRef} type="button" className={styles.viewerBtn} onClick={onClose} aria-label="Đóng" title="Đóng (Esc)">
          <X size={20} />
        </button>
      </div>
      <div className={zoomed ? `${styles.viewerStage} ${styles.viewerStageZoom}` : styles.viewerStage}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className={zoomed ? styles.viewerImgZoom : styles.viewerImg}
          src={url}
          alt={name}
          onClick={(event) => {
            event.stopPropagation();
            setZoomed((value) => !value);
          }}
        />
      </div>
    </div>,
    document.body,
  );
}
