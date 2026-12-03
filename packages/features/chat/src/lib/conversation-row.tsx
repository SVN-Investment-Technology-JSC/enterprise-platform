'use client';

import { ExternalLink, MoreHorizontal } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import styles from './chat.module.scss';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';

/**
 * Một dòng của danh sách cuộc trò chuyện kèm menu tuỳ chọn: bấm chuột phải, nút "…" khi rê chuột/tab tới, hoặc phím Menu / Shift+F10.
 * Dùng chung cho chat nội bộ và trao đổi công việc. Nút chính và nút "…" là hai nút anh em (không lồng nhau).
 */
export function ConversationRow({
  label,
  className,
  active,
  onOpen,
  buildMenu,
  detailHref,
  children,
}: {
  /** Tên cuộc trò chuyện, dùng cho nhãn truy cập của menu. */
  label: string;
  className: string;
  active: boolean;
  onOpen: () => void;
  buildMenu: () => MenuItemSpec[];
  /** Có thì hiện nút "Xem chi tiết" (mở trang chi tiết ở tab mới) cạnh nút "…". */
  detailHref?: string;
  children: ReactNode;
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setPoint(null), []);

  return (
    <div
      ref={root}
      role="listitem"
      className={styles.itemRow}
      data-menu-open={point ? 'true' : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        // Phím Menu / Shift+F10 sinh sự kiện không có toạ độ chuột: mở ngay dưới dòng.
        if (event.clientX === 0 && event.clientY === 0) {
          const rect = root.current?.getBoundingClientRect();
          setPoint({ x: (rect?.left ?? 0) + 24, y: (rect?.top ?? 0) + (rect?.height ?? 0) });
        } else setPoint({ x: event.clientX, y: event.clientY });
      }}
    >
      <button type="button" aria-current={active ? 'true' : undefined} className={className} onClick={onOpen}>
        {children}
      </button>
      {detailHref ? (
        <a
          className={`${styles.itemMore} ${styles.itemDetail}`}
          href={detailHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Xem chi tiết ${label}`}
          title="Xem chi tiết (mở tab mới)"
          onClick={(event) => event.stopPropagation()}
        >
          <ExternalLink aria-hidden="true" />
        </a>
      ) : null}
      <button
        type="button"
        className={styles.itemMore}
        aria-label={`Tuỳ chọn cuộc trò chuyện ${label}`}
        title="Tuỳ chọn"
        aria-haspopup="menu"
        aria-expanded={point ? true : undefined}
        onClick={(event) => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setPoint(point ? null : { x: rect.right - 8, y: rect.bottom + 4 });
        }}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {point ? <ConversationMenu x={point.x} y={point.y} label={`Tuỳ chọn ${label}`} items={buildMenu()} onClose={close} /> : null}
    </div>
  );
}
