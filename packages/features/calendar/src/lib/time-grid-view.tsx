'use client';

import { lunarLabel, lunarTitle } from './lunar';
import { useMemo, type MouseEvent } from 'react';
import { isBarItem, itemDays, layoutTimedColumns, layoutWeek, timedItemsOfDay, type DisplayItem } from './calendar-layout';
import { minutesOfDay, pad2, parseHhmm, sameDay, toYmd, WEEKDAY_SHORT, weekdayIndex } from './date-utils';
import { ItemChip } from './item-chip';
import { itemTimeLabel, itemTitle, itemTarget, readableTextColor, safeColor, subjectLabel } from './item-view';
import styles from './calendar-views.module.css';

export const HOUR_HEIGHT = 48;

/** Khung giờ hiển thị theo cấu hình (làm tròn ra giờ), tối thiểu 4 giờ. */
export function hourRange(dayStart: string, dayEnd: string): { readonly start: number; readonly end: number } {
  const startMin = Math.floor((parseHhmm(dayStart) ?? 8 * 60) / 60) * 60;
  let endMin = Math.ceil((parseHhmm(dayEnd) ?? 18 * 60) / 60) * 60;
  endMin = Math.min(Math.max(endMin, startMin + 4 * 60), 24 * 60);
  return { start: Math.min(startMin, endMin - 4 * 60), end: endMin };
}

/**
 * Lưới giờ cho xem Tuần (7 cột) và Ngày (1 cột): dải trên cùng là các thanh cả ngày/nhiều ngày xếp theo làn, bên dưới là
 * cột giờ. Mục chồng giờ đứng cạnh nhau. Bấm vào chỗ trống của cột để tạo lịch tại giờ đó (làm tròn 30 phút).
 */
export function TimeGridView({
  items,
  days,
  today,
  dayStart,
  dayEnd,
  showSubject,
  canCreate,
  onOpenItem,
  onCreateAt,
}: {
  readonly items: readonly DisplayItem[];
  readonly days: readonly Date[];
  readonly today: Date;
  readonly dayStart: string;
  readonly dayEnd: string;
  readonly showSubject: boolean;
  readonly canCreate: boolean;
  readonly onOpenItem: (item: DisplayItem) => void;
  readonly onCreateAt: (day: Date, startMinutes: number) => void;
}) {
  const range = useMemo(() => hourRange(dayStart, dayEnd), [dayStart, dayEnd]);
  const hours = useMemo(() => Array.from({ length: (range.end - range.start) / 60 }, (_, index) => range.start / 60 + index), [range]);
  const single = days.length === 1;
  const band = useMemo(() => {
    const bars = items.filter((item) => {
      if (!isBarItem(item)) return false;
      if (days.length > 1) return true;
      const span = itemDays(item);
      return span.first.getTime() <= days[0].getTime() && span.last.getTime() >= days[0].getTime();
    });
    return layoutWeek(bars, days[0]);
  }, [items, days]);
  const columnsOf = (day: Date) => layoutTimedColumns(timedItemsOfDay(items, day), range.start, range.end);

  const createAt = (event: MouseEvent<HTMLDivElement>, day: Date) => {
    if (!canCreate || event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const minutes = range.start + Math.floor(((event.clientY - rect.top) / HOUR_HEIGHT) * 2) * 30;
    onCreateAt(day, Math.min(Math.max(minutes, range.start), range.end - 30));
  };

  const template = `repeat(${days.length}, minmax(0, 1fr))`;
  const nowMin = minutesOfDay(new Date());
  return (
    <div className={`${styles.timeGrid} ${single ? styles.timeGridSingle : ''}`} role="grid" aria-label={single ? 'Lịch ngày' : 'Lịch tuần'}>
      <div className={styles.tgHead}>
        <div className={styles.tgGutter} />
        <div className={styles.tgHeadDays} style={{ gridTemplateColumns: template }}>
          {days.map((day) => (
            <div key={toYmd(day)} className={`${styles.tgDayHead} ${sameDay(day, today) ? styles.tgToday : ''}`} role="columnheader">
              <span>{WEEKDAY_SHORT[weekdayIndex(day)]}</span>
              <strong>{day.getDate()}</strong>
              <span className={styles.lunar} title={lunarTitle(day)}>
                Âm {lunarLabel(day)}
              </span>
            </div>
          ))}
        </div>
      </div>
      {band.segments.length > 0 ? (
        <div className={styles.tgHead}>
          <div className={`${styles.tgGutter} ${styles.tgGutterLabel}`}>Cả ngày</div>
          <div
            className={styles.tgBand}
            style={{ gridTemplateColumns: template, gridTemplateRows: `repeat(${band.laneCount}, var(--lane-h))` }}
          >
            {band.segments.map((segment) => (
              <div
                key={`${segment.item.key}:${segment.startCol}`}
                className={styles.segment}
                style={{
                  gridColumn: `${segment.startCol + 1} / ${Math.min(segment.endCol, days.length - 1) + 2}`,
                  gridRow: segment.lane + 1,
                }}
              >
                <ItemChip
                  item={segment.item}
                  variant="bar"
                  showSubject={showSubject}
                  clippedStart={segment.clippedStart}
                  clippedEnd={segment.clippedEnd}
                  onOpen={onOpenItem}
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className={styles.tgScroll}>
        <div className={styles.tgBody} style={{ height: hours.length * HOUR_HEIGHT }}>
          <div className={styles.tgGutter}>
            {hours.map((hour) => (
              <div key={hour} className={styles.tgHourLabel} style={{ height: HOUR_HEIGHT }}>
                {pad2(hour)}:00
              </div>
            ))}
          </div>
          <div className={styles.tgColumns} style={{ gridTemplateColumns: template }}>
            {days.map((day) => (
              <div
                key={toYmd(day)}
                className={`${styles.tgColumn} ${weekdayIndex(day) >= 5 ? styles.weekendBg : ''}`}
                style={{ backgroundSize: `100% ${HOUR_HEIGHT}px` }}
                onClick={(event) => createAt(event, day)}
              >
                {columnsOf(day).map((box) => {
                  const color = safeColor(box.item.color);
                  const target = itemTarget(box.item);
                  const subject = showSubject ? subjectLabel(box.item) : '';
                  return (
                    <button
                      type="button"
                      key={box.item.key}
                      className={`${styles.timedBox} ${box.item.masked ? styles.masked : ''}`}
                      aria-disabled={!target}
                      title={[itemTimeLabel(box.item), itemTitle(box.item), subject, box.item.roomName].filter(Boolean).join(' - ')}
                      style={{
                        top: ((box.startMin - range.start) / 60) * HOUR_HEIGHT,
                        height: Math.max(((box.endMin - box.startMin) / 60) * HOUR_HEIGHT - 2, 18),
                        left: `${(box.col / box.cols) * 100}%`,
                        width: `calc(${100 / box.cols}% - 2px)`,
                        background: color,
                        color: readableTextColor(color),
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (target) onOpenItem(box.item);
                      }}
                    >
                      <strong>{itemTitle(box.item)}</strong>
                      <span>{itemTimeLabel(box.item)}</span>
                      {subject ? <span>{subject}</span> : null}
                    </button>
                  );
                })}
                {sameDay(day, today) && nowMin >= range.start && nowMin <= range.end ? (
                  <div className={styles.nowLine} style={{ top: ((nowMin - range.start) / 60) * HOUR_HEIGHT }} aria-hidden />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
