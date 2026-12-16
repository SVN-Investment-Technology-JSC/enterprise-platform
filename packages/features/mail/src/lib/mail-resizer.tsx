'use client';

import { useRef } from 'react';
import styles from './mail.module.css';

export interface ResizerProps {
  readonly label: string;
  /** Vị trí con trỏ theo toạ độ trang khi đang kéo. */
  readonly onDrag: (clientX: number) => void;
  /** Bấm phím mũi tên: dịch ngần này px. */
  readonly onNudge: (delta: number) => void;
  readonly onCommit: () => void;
  readonly onReset: () => void;
}

/** Thanh chia cột kéo được (chuột, cảm ứng, bàn phím); nhả ra là lưu độ rộng. */
export function Resizer({ label, onDrag, onNudge, onCommit, onReset }: ResizerProps) {
  const active = useRef(false);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={`${label} (kéo để đổi, bấm đúp để đặt lại)`}
      tabIndex={0}
      className={styles.resizer}
      onPointerDown={(event) => {
        active.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.active = 'true';
      }}
      onPointerMove={(event) => {
        if (active.current) onDrag(event.clientX);
      }}
      onPointerUp={(event) => {
        if (!active.current) return;
        active.current = false;
        event.currentTarget.dataset.active = 'false';
        onCommit();
      }}
      onPointerCancel={(event) => {
        active.current = false;
        event.currentTarget.dataset.active = 'false';
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          onNudge(event.key === 'ArrowLeft' ? -16 : 16);
          onCommit();
        }
      }}
    />
  );
}
