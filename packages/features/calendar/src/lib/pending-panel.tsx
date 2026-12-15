'use client';

import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { safeColor, splitRangeLabel } from './item-view';
import { approverLabel, pendingRangeLabel, pendingSubtitle, safeInternalLink } from './pending-model';
import viewStyles from './calendar-views.module.css';
import styles from './pending-panel.module.css';

/**
 * Một đơn chờ duyệt theo CÙNG dòng với lịch đã duyệt trong hộp ngày (vạch màu, cột giờ, tiêu đề đậm, dòng phụ "Loại - Người");
 * chỉ khác viền nét đứt, nền nhạt và phần "Chờ <người duyệt>" màu cam ở dòng phụ.
 */
export function PendingAgendaRow({ item, onOpen }: { readonly item: CalendarPendingItem; readonly onOpen: (href: string) => void }) {
  const href = safeInternalLink(item.link);
  const range = pendingRangeLabel(item);
  const [timeMain, timeNote] = splitRangeLabel(range || 'Cả ngày');
  const waiting = approverLabel(item.approverNames);
  const name = item.subjectName ?? 'Không rõ tên';
  return (
    <button
      type="button"
      className={`${viewStyles.agendaRow} ${styles.agendaPending}`}
      style={{ ['--pending-color' as string]: safeColor(item.color) }}
      disabled={!href}
      onClick={() => href && onOpen(href)}
    >
      <span className={viewStyles.agendaBar} style={{ background: safeColor(item.color) }} aria-hidden />
      <span className={viewStyles.agendaTime}>
        <span className={viewStyles.agendaTimeLine}>{timeMain}</span>
        {timeNote ? <span className={viewStyles.agendaTimeLine}>{timeNote}</span> : null}
      </span>
      <span className={viewStyles.agendaMain}>
        <span className={viewStyles.agendaName}>{name}</span>
        <span className={viewStyles.agendaSub}>{pendingSubtitle(item)}</span>
        <span className={styles.agendaWait}>{waiting || 'Chờ duyệt'}</span>
      </span>
    </button>
  );
}
