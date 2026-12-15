'use client';

import type { CalendarPendingItem } from '@enterprise-platform/contracts-calendar';
import { ChevronDown, Loader2 } from 'lucide-react';
import { useMemo } from 'react';
import { safeColor } from './item-view';
import { approverLabel, groupPending, pendingRangeLabel, safeInternalLink } from './pending-model';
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
                {group.items.map((item) => {
                  const href = safeInternalLink(item.link);
                  const range = pendingRangeLabel(item);
                  const waiting = approverLabel(item.approverNames);
                  const name = item.subjectName ?? 'Không rõ tên';
                  return (
                    <li key={item.key}>
                      <button
                        type="button"
                        className={styles.row}
                        style={{ ['--pending-color' as string]: safeColor(item.color) }}
                        disabled={!href}
                        title={[name, item.title, range, waiting].filter(Boolean).join(' - ')}
                        onClick={() => href && onOpen(href)}
                      >
                        <span className={styles.rowTop}>
                          <span className={styles.person}>{name}</span>
                          {range ? <span className={styles.range}>{range}</span> : null}
                        </span>
                        <span className={styles.rowBottom}>
                          <span className={styles.kind}>{item.title}</span>
                          <span className={styles.status}>{waiting || 'Chờ duyệt'}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </aside>
  );
}
