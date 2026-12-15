'use client';

import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { ChevronDown, Loader2 } from 'lucide-react';
import { useMemo } from 'react';
import { safeColor, splitRangeLabel } from './item-view';
import { approverLabel, groupPending, pendingRangeLabel, pendingSubtitle, safeInternalLink } from './pending-model';
import viewStyles from './calendar-views.module.css';
import styles from './pending-panel.module.css';

/**
 * Cột "Chờ duyệt": đơn nghỉ và công tác CHƯA duyệt của những người đang xem, tách riêng khỏi lưới lịch (lưới chỉ có đơn đã
 * duyệt). Chỉ xem: bấm một đơn mở đơn đó (đơn của mình ở "Đơn từ của tôi", đơn người khác ở màn Duyệt đơn). Màn hẹp thì
 * thu gọn thành một khối dưới lịch (`collapsible`), bấm tiêu đề để mở.
 */
export function PendingPanel({
  items,
  loading,
  error,
  collapsible,
  open,
  onToggle,
  onOpen,
}: {
  readonly items: readonly CalendarPendingItem[];
  readonly loading: boolean;
  readonly error: string;
  /** Đang xếp dưới lưới (hẹp): tiêu đề là nút thu gọn/mở. */
  readonly collapsible: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpen: (href: string) => void;
}) {
  const groups = useMemo(() => groupPending(items), [items]);
  const bodyVisible = !collapsible || open;
  const heading = (
    <>
      <span className={styles.title}>
        Chờ duyệt <span className={styles.count}>({items.length})</span>
      </span>
      {loading ? <Loader2 size={14} className={styles.spin} aria-label="Đang tải" /> : null}
      {collapsible ? <ChevronDown size={16} className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`} aria-hidden /> : null}
    </>
  );
  return (
    <aside className={styles.panel} aria-label="Đơn chờ duyệt" data-collapsible={collapsible ? 'true' : 'false'}>
      {collapsible ? (
        <button type="button" className={`${styles.head} ${styles.headBtn}`} aria-expanded={open} aria-controls="calendar-pending-body" onClick={onToggle}>
          {heading}
        </button>
      ) : (
        <h3 className={styles.head}>{heading}</h3>
      )}
      {bodyVisible ? (
        <div id="calendar-pending-body" className={styles.body}>
          {error ? <p className={styles.error}>{error}</p> : null}
          {!error && items.length === 0 ? <p className={styles.empty}>{loading ? 'Đang tải...' : 'Không có đơn chờ duyệt'}</p> : null}
          {groups.map((group) => (
            <section key={group.date} className={styles.group} aria-label={`Từ ${group.label}`}>
              <h4 className={styles.groupTitle}>{group.label}</h4>
              <ul className={styles.list}>
                {group.items.map((item) => (
                  <li key={item.key}>
                    <PendingRow item={item} onOpen={onOpen} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </aside>
  );
}

/** Một đơn chờ duyệt: người, loại, khoảng ngày/nửa ngày, người chờ duyệt; thẻ viền nét đứt, bấm mở đơn. Dùng ở cột và ở hộp ngày. */
export function PendingRow({ item, onOpen }: { readonly item: CalendarPendingItem; readonly onOpen: (href: string) => void }) {
  const href = safeInternalLink(item.link);
  const range = pendingRangeLabel(item);
  const waiting = approverLabel(item.approverNames);
  const name = item.subjectName ?? 'Không rõ tên';
  return (
    <button
      type="button"
      className={styles.row}
      style={{ ['--pending-color' as string]: safeColor(item.color) }}
      disabled={!href}
      title={[name, pendingSubtitle(item), range, waiting].filter(Boolean).join(' - ')}
      onClick={() => href && onOpen(href)}
    >
      <span className={styles.rowTop}>
        <span className={styles.person}>{name}</span>
        {range ? <span className={styles.range}>{range}</span> : null}
      </span>
      <span className={styles.rowBottom}>
        <span className={styles.kind}>{pendingSubtitle(item)}</span>
        <span className={styles.status}>{waiting || 'Chờ duyệt'}</span>
      </span>
    </button>
  );
}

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
