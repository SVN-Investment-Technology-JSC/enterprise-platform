'use client';

import { contextMenuHandler, copyItem } from '@enterprise-platform/shared-ui/context-menu';
import type { MouseEvent } from 'react';
import type { DisplayItem } from './calendar-layout';
import { itemStartLabel, itemTarget, itemTimeLabel, itemTitle, readableTextColor, safeColor, subjectLabel } from './item-view';
import styles from './calendar-views.module.css';

/** Một mục trên lưới: thanh tô màu (nhiều ngày, cả ngày) hoặc dòng có chấm màu và giờ (mục có giờ trong ngày). */
export function ItemChip({
  item,
  variant,
  showSubject,
  clippedStart,
  clippedEnd,
  onOpen,
}: {
  readonly item: DisplayItem;
  readonly variant: 'bar' | 'line';
  readonly showSubject: boolean;
  readonly clippedStart?: boolean;
  readonly clippedEnd?: boolean;
  readonly onOpen: (item: DisplayItem) => void;
}) {
  const color = safeColor(item.color);
  // Tên người đứng trước nội dung ("Trần Quốc Vương: Công tác: Bình Phước"); sinh nhật đã có tên trong tiêu đề nên không lặp lại.
  const subject = showSubject && item.source !== 'BIRTHDAY' ? subjectLabel(item) : '';
  const title = itemTitle(item);
  const text = [itemStartLabel(item), title].filter(Boolean).join(' ');
  const interactive = itemTarget(item) !== null;
  const full = [itemTimeLabel(item), title, subject, item.roomName].filter(Boolean).join(' - ');
  const click = (event: MouseEvent) => {
    event.stopPropagation();
    if (interactive) onOpen(item);
  };
  // Menu chuột phải của mục lịch: xem chi tiết (như bấm), sao chép tiêu đề và dòng đầy đủ (giờ - tiêu đề - người - phòng).
  const onContextMenu = contextMenuHandler(() => ({
    id: 'calendar-item',
    title,
    items: [
      interactive ? { id: 'open', label: 'Xem chi tiết', onSelect: () => onOpen(item) } : null,
      copyItem('copy-title', 'Sao chép tiêu đề', title),
      copyItem('copy-full', 'Sao chép thời gian và nội dung', full),
    ],
  }));
  return variant === 'bar' ? (
    <button
      type="button"
      className={`${styles.bar} ${clippedStart ? styles.barClipStart : ''} ${clippedEnd ? styles.barClipEnd : ''} ${item.masked ? styles.masked : ''}`}
      style={{ background: color, color: readableTextColor(color) }}
      title={full}
      aria-disabled={!interactive}
      onClick={click}
      onContextMenu={onContextMenu}
    >
      {subject ? <span className={styles.chipSubject}>{subject}</span> : null}
      <span className={styles.chipText}>{text}</span>
    </button>
  ) : (
    <button type="button" className={`${styles.line} ${item.masked ? styles.masked : ''}`} title={full} aria-disabled={!interactive} onClick={click} onContextMenu={onContextMenu}>
      <span className={styles.lineDot} style={{ background: color }} aria-hidden />
      {subject ? <span className={styles.chipSubject}>{subject}</span> : null}
      <span className={styles.chipText}>{text}</span>
    </button>
  );
}
