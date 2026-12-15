'use client';

import { contextMenuHandler } from '@enterprise-platform/shared-ui/context-menu';
import { lunarLabel, lunarTitle } from './lunar';
import { useMemo } from 'react';
import { chunkWeeks, isBarItem, layoutWeek, monthGrid, type DisplayItem } from './calendar-layout';
import { sameDay, toYmd, WEEKDAY_SHORT, WEEKDAY_TINY } from './date-utils';
import { ItemChip } from './item-chip';
import pendingStyles from './pending-panel.module.css';
import styles from './calendar-views.module.css';

const MAX_LANES = 3;

/**
 * Lưới tháng 7 cột (Thứ 2 đến Chủ nhật). Mục nhiều ngày và cả ngày là thanh ngang qua các ô; mục có giờ là dòng có chấm
 * màu. Ô quá `MAX_LANES` mục thì hiện "+ N lịch khác" mở danh sách của ngày đó.
 */
export function MonthView({
  items,
  anchor,
  today,
  showSubject,
  narrow,
  canCreate,
  clickOpensDay = false,
  moreLabel = 'lịch',
  createLabel = 'Tạo sự kiện',
  pendingCounts,
  onOpenItem,
  onCreateOnDay,
  onOpenDay,
}: {
  readonly items: readonly DisplayItem[];
  readonly anchor: Date;
  readonly today: Date;
  readonly showSubject: boolean;
  readonly narrow: boolean;
  readonly canCreate: boolean;
  /** Bấm ô ngày trống mở danh sách của ngày (thay vì tạo lịch); tạo lịch vẫn có ở menu chuột phải. */
  readonly clickOpensDay?: boolean;
  /** Chữ trong "+ N ... khác" (lịch, chuyến). */
  readonly moreLabel?: string;
  /** Chữ của mục tạo mới trong menu chuột phải (Tạo sự kiện, Điều xe). */
  readonly createLabel?: string;
  /** Số đơn chờ duyệt theo ngày (yyyy-mm-dd) để đánh dấu ô; bấm dấu mở hộp danh sách của ngày. */
  readonly pendingCounts?: ReadonlyMap<string, number>;
  readonly onOpenItem: (item: DisplayItem) => void;
  readonly onCreateOnDay: (day: Date) => void;
  readonly onOpenDay: (day: Date) => void;
}) {
  /** Menu chuột phải của một ô ngày: tạo sự kiện vào ngày đó (khi được tạo), xem lịch cả ngày. */
  const dayMenu = (day: Date) =>
    contextMenuHandler(() => {
      const label = `${day.getDate()}/${day.getMonth() + 1}`;
      return {
        id: 'calendar-day',
        title: `Ngày ${label}`,
        items: [
          canCreate ? { id: 'create-on-day', label: `${createLabel} ngày ${label}`, onSelect: () => onCreateOnDay(day) } : null,
          { id: 'open-day', label: `Xem ${moreLabel} ngày ${label}`, onSelect: () => onOpenDay(day) },
        ],
      };
    });
  const weeks = useMemo(() => chunkWeeks(monthGrid(anchor)), [anchor]);
  const layouts = useMemo(() => weeks.map((week) => layoutWeek(items, week[0], MAX_LANES)), [items, weeks]);

  return (
    <div className={styles.month} role="grid" aria-label="Lịch tháng">
      <div className={styles.monthHead} role="row">
        {WEEKDAY_SHORT.map((label, index) => (
          <div key={label} className={`${styles.monthHeadCell} ${index >= 5 ? styles.weekend : ''}`} role="columnheader">
            <span className={styles.longLabel}>{label}</span>
            <span className={styles.shortLabel}>{WEEKDAY_TINY[index]}</span>
          </div>
        ))}
      </div>
      <div className={styles.monthBody}>
        {weeks.map((week, weekIndex) => {
          const layout = layouts[weekIndex];
          const moreRow = layout.laneCount + 2;
          return (
            <div key={toYmd(week[0])} className={styles.weekRow} role="row">
              <div className={styles.weekBg} aria-hidden>
                {week.map((day) => (
                  <div
                    key={toYmd(day)}
                    className={`${styles.dayBg} ${day.getMonth() !== anchor.getMonth() ? styles.otherMonth : ''} ${day.getDay() === 0 || day.getDay() === 6 ? styles.weekendBg : ''}`}
                    onClick={() => (narrow || clickOpensDay || !canCreate ? onOpenDay(day) : onCreateOnDay(day))}
                    onContextMenu={dayMenu(day)}
                  />
                ))}
              </div>
              <div className={styles.weekFg} style={{ gridTemplateRows: `auto repeat(${layout.laneCount}, var(--lane-h)) auto` }}>
                {week.map((day, col) => (
                  <div key={toYmd(day)} className={styles.dayNumberCell} style={{ gridColumn: col + 1, gridRow: 1 }} role="gridcell" data-pending={pendingCounts?.get(toYmd(day)) ? 'true' : undefined} onContextMenu={dayMenu(day)}>
                    <button
                      type="button"
                      className={`${styles.dayNumber} ${sameDay(day, today) ? styles.today : ''} ${day.getMonth() !== anchor.getMonth() ? styles.dimNumber : ''}`}
                      aria-label={`Ngày ${day.getDate()}/${day.getMonth() + 1}`}
                      onClick={() => onOpenDay(day)}
                    >
                      {day.getDate()}
                    </button>
                    <span className={`${styles.lunar} ${day.getMonth() !== anchor.getMonth() ? styles.dimNumber : ''}`} title={lunarTitle(day)}>
                      {lunarLabel(day)}
                    </span>
                    {pendingCounts?.get(toYmd(day)) ? (
                      <button
                        type="button"
                        className={pendingStyles.dayMark}
                        title={`${pendingCounts.get(toYmd(day))} đơn chờ duyệt`}
                        aria-label={`${pendingCounts.get(toYmd(day))} đơn chờ duyệt ngày ${day.getDate()}/${day.getMonth() + 1}`}
                        onClick={() => onOpenDay(day)}
                      >
                        {pendingCounts.get(toYmd(day))}
                      </button>
                    ) : null}
                  </div>
                ))}
                {layout.segments.map((segment) => (
                  <div
                    key={`${segment.item.key}:${segment.startCol}`}
                    className={styles.segment}
                    style={{ gridColumn: `${segment.startCol + 1} / ${segment.endCol + 2}`, gridRow: segment.lane + 2 }}
                  >
                    <ItemChip
                      item={segment.item}
                      variant={isBarItem(segment.item) ? 'bar' : 'line'}
                      showSubject={showSubject}
                      clippedStart={segment.clippedStart}
                      clippedEnd={segment.clippedEnd}
                      onOpen={onOpenItem}
                    />
                  </div>
                ))}
                {layout.hidden.map((count, col) =>
                  count > 0 ? (
                    <div key={`more-${col}`} className={styles.moreCell} style={{ gridColumn: col + 1, gridRow: moreRow }}>
                      <button type="button" className={styles.moreBtn} onClick={() => onOpenDay(week[col])}>
                        + {count} {moreLabel} khác
                      </button>
                    </div>
                  ) : null,
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
