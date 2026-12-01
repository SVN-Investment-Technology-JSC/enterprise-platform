'use client';

import { useMemo } from 'react';
import { groupByDay, viewDays, type DisplayItem } from './calendar-layout';
import { dayTitle, sameDay, toYmd } from './date-utils';
import { itemTarget, itemTimeLabel, itemTitle, safeColor, sourceLabel, subjectLabel } from './item-view';
import styles from './calendar-views.module.css';

/** Danh sách (agenda): các ngày trong tháng có lịch, mỗi ngày một khối, mỗi mục một dòng. */
export function AgendaView({
  items,
  anchor,
  today,
  showSubject,
  onOpenItem,
}: {
  readonly items: readonly DisplayItem[];
  readonly anchor: Date;
  readonly today: Date;
  readonly showSubject: boolean;
  readonly onOpenItem: (item: DisplayItem) => void;
}) {
  const days = useMemo(() => viewDays('agenda', anchor), [anchor]);
  const grouped = useMemo(() => groupByDay(items, days), [items, days]);
  const filled = days.filter((day) => (grouped.get(toYmd(day))?.length ?? 0) > 0);
  if (filled.length === 0) return <p className={styles.agendaEmpty}>Không có lịch nào trong tháng này.</p>;
  return (
    <div className={styles.agenda}>
      {filled.map((day) => (
        <section key={toYmd(day)} className={styles.agendaDay} aria-label={dayTitle(day)}>
          <h3 className={`${styles.agendaDayTitle} ${sameDay(day, today) ? styles.agendaToday : ''}`}>{dayTitle(day)}</h3>
          <ul className={styles.agendaList}>
            {(grouped.get(toYmd(day)) ?? []).map((item) => {
              const subject = showSubject ? subjectLabel(item) : '';
              const interactive = itemTarget(item) !== null;
              return (
                <li key={item.key}>
                  <button type="button" className={styles.agendaRow} aria-disabled={!interactive} onClick={() => interactive && onOpenItem(item)}>
                    <span className={styles.agendaBar} style={{ background: safeColor(item.color) }} aria-hidden />
                    <span className={styles.agendaTime}>{itemTimeLabel(item)}</span>
                    <span className={styles.agendaMain}>
                      <strong>{itemTitle(item)}</strong>
                      <span className={styles.agendaMeta}>
                        {[sourceLabel(item), item.roomName, subject].filter(Boolean).join(' - ')}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
