'use client';

import { useEffect, useMemo } from 'react';
import styles from './screen-agent-hud.module.scss';
import type { ScreenConfirmRect, ScreenHudState } from './screen-agent-types';

const POPOVER_WIDTH = 320;
const POPOVER_ESTIMATED_HEIGHT = 164;
const VIEWPORT_PADDING = 12;
const ANCHOR_GAP = 10;

export interface ScreenAgentHudProps {
  readonly state: ScreenHudState | null;
  readonly onStop: () => void;
  readonly onOpenChat: () => void;
  readonly onConfirmDecision: (confirmId: string, approved: boolean) => void;
}

function computePopoverPosition(rect: ScreenConfirmRect): { readonly top: number; readonly left: number } {
  const viewportWidth = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024;
  const viewportHeight = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;

  const preferredLeft = rect.left + rect.width / 2 - POPOVER_WIDTH / 2;
  const maxLeft = Math.max(VIEWPORT_PADDING, viewportWidth - POPOVER_WIDTH - VIEWPORT_PADDING);
  const left = Math.min(Math.max(VIEWPORT_PADDING, preferredLeft), maxLeft);

  const belowTop = rect.top + rect.height + ANCHOR_GAP;
  const fitsBelow = belowTop + POPOVER_ESTIMATED_HEIGHT <= viewportHeight - VIEWPORT_PADDING;
  const aboveTop = rect.top - POPOVER_ESTIMATED_HEIGHT - ANCHOR_GAP;
  const preferredTop = fitsBelow ? belowTop : aboveTop;
  const maxTop = Math.max(VIEWPORT_PADDING, viewportHeight - POPOVER_ESTIMATED_HEIGHT - VIEWPORT_PADDING);
  const top = Math.min(Math.max(VIEWPORT_PADDING, preferredTop), maxTop);

  return { top: Math.round(top), left: Math.round(left) };
}

/**
 * Thanh nổi HUD + hộp xác nhận (Confirm Gate) nổi trên lớp phủ `SimulatorMask` (`z-index: 2147483647`).
 * Cả hai vùng đều gắn `data-page-agent-ignore="true"` để Trợ lý không bao giờ tự thao tác vào chính nó.
 */
export function ScreenAgentHud({ state, onStop, onOpenChat, onConfirmDecision }: ScreenAgentHudProps) {
  const isActive = state !== null && (state.status === 'running' || state.status === 'confirming');

  // Bắt phím Esc ở pha capture để dừng ngay cả khi lớp phủ đang chặn sự kiện bàn phím.
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onStop();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [isActive, onStop]);

  const confirm = isActive ? state.confirm : undefined;
  const popoverPosition = useMemo(
    () => (confirm ? computePopoverPosition(confirm.rect) : null),
    [confirm],
  );

  if (!isActive || !state) return null;

  const isConfirming = state.status === 'confirming' || Boolean(confirm);
  const displayStep = Math.max(1, state.step);

  return (
    <>
      {confirm && popoverPosition ? (
        <div
          role="alertdialog"
          aria-modal="false"
          aria-label="Xác nhận thao tác Trợ lý"
          data-page-agent-ignore="true"
          data-browser-use-ignore="true"
          data-screen-agent-hud="true"
          className={[
            styles.confirmPopover,
            confirm.risk === 'destructive' ? styles.confirmDestructive : styles.confirmCommit,
          ].join(' ')}
          style={{ top: `${popoverPosition.top}px`, left: `${popoverPosition.left}px` }}
        >
          <p className={styles.confirmTitle}>
            {confirm.action === 'select' ? 'Trợ lý sắp chọn ' : 'Trợ lý sắp bấm '}
            <strong>{confirm.label}</strong>
          </p>
          <p className={styles.confirmNote}>
            {confirm.risk === 'destructive'
              ? 'Thao tác này có thể xóa, hủy hoặc phê duyệt dữ liệu quan trọng. Vui lòng kiểm tra kỹ trước khi cho phép.'
              : 'Thao tác này có thể lưu hoặc gửi thay đổi vào hệ thống. Bạn có muốn Trợ lý tiếp tục?'}
          </p>
          <div className={styles.confirmActions}>
            <button
              type="button"
              className={styles.confirmRejectButton}
              onClick={() => onConfirmDecision(confirm.id, false)}
            >
              Dừng lại
            </button>
            <button
              type="button"
              className={
                confirm.risk === 'destructive'
                  ? styles.confirmApproveDestructive
                  : styles.confirmApproveCommit
              }
              onClick={() => onConfirmDecision(confirm.id, true)}
            >
              Cho phép bấm
            </button>
          </div>
        </div>
      ) : null}

      <div
        id="savina-screen-agent-hud"
        role="status"
        aria-live="polite"
        data-page-agent-ignore="true"
        data-browser-use-ignore="true"
        data-screen-agent-hud="true"
        className={[styles.hud, isConfirming ? styles.hudConfirming : ''].filter(Boolean).join(' ')}
      >
        <span
          aria-hidden="true"
          className={[styles.statusDot, isConfirming ? styles.statusDotConfirming : '']
            .filter(Boolean)
            .join(' ')}
        />
        <div className={styles.info}>
          <div className={styles.headerRow}>
            <span className={styles.task} title={state.task}>
              {state.task}
            </span>
            <span className={styles.stepBadge}>
              Bước {displayStep}/{state.maxSteps}
            </span>
          </div>
          <span className={styles.actionLabel} title={state.actionLabel}>
            {state.actionLabel}
          </span>
        </div>
        <div className={styles.controls}>
          <button type="button" className={styles.chatButton} onClick={onOpenChat}>
            Mở chat
          </button>
          <button type="button" className={styles.stopButton} onClick={onStop}>
            Dừng (Esc)
          </button>
        </div>
      </div>
    </>
  );
}
