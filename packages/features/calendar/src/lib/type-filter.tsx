'use client';

import { CALENDAR_SOURCE_LABEL, type CalendarSettings, type CalendarSource } from '@enterprise-platform/contracts-calendar';
import { ChevronDown, Filter } from 'lucide-react';
import { isChecked, toggleAmong, toggleSource } from './filter-model';
import { PopoverButton } from './popover';
import { safeColor } from './item-view';
import styles from './calendar-ui.module.css';

/** Bộ lọc "Loại lịch": chọn nguồn (Lịch, Nghỉ phép, Công tác, Sinh nhật, Ngày lễ) và các loại lịch do tenant cấu hình. */
export function TypeFilter({
  settings,
  sources,
  typeIds,
  onSourcesChange,
  onTypeIdsChange,
}: {
  readonly settings: CalendarSettings | null;
  readonly sources: readonly CalendarSource[];
  readonly typeIds: readonly string[];
  readonly onSourcesChange: (next: CalendarSource[]) => void;
  readonly onTypeIdsChange: (next: string[]) => void;
}) {
  const feeds = settings?.feeds ?? [];
  const available: CalendarSource[] = ['EVENT', ...feeds.filter((feed) => feed.enabled).map((feed) => feed.source)];
  const types = (settings?.eventTypes ?? []).filter((type) => type.active).sort((a, b) => a.sortOrder - b.sortOrder);
  const typeKeys = types.map((type) => type.id);
  const hidden = available.filter((source) => !sources.includes(source)).length + (typeIds.length > 0 ? 1 : 0);
  return (
    <PopoverButton
      label={
        <>
          <Filter size={15} aria-hidden /> Loại lịch{hidden > 0 ? ` (đang lọc)` : ''} <ChevronDown size={14} aria-hidden />
        </>
      }
      buttonClassName={styles.filterBtn}
      width={280}
      ariaLabel="Lọc theo loại lịch"
    >
      {() => (
        <div className={styles.popBody}>
          <div className={styles.popScroll}>
            <div className={styles.popGroup}>
              <strong className={styles.popGroupTitle}>Nguồn</strong>
              {available.map((source) => (
                <label key={source} className={styles.popRow}>
                  <input type="checkbox" checked={sources.includes(source)} onChange={() => onSourcesChange(toggleSource(sources, source, available))} />
                  <span className={styles.personName}>{CALENDAR_SOURCE_LABEL[source]}</span>
                  <span
                    className={styles.dot}
                    style={{ background: safeColor(source === 'EVENT' ? undefined : feeds.find((feed) => feed.source === source)?.color) }}
                    aria-hidden
                  />
                </label>
              ))}
            </div>
            {types.length > 0 ? (
              <div className={styles.popGroup}>
                <strong className={styles.popGroupTitle}>Loại lịch</strong>
                {types.map((type) => (
                  <label key={type.id} className={styles.popRow}>
                    <input type="checkbox" checked={isChecked(typeIds, type.id)} onChange={() => onTypeIdsChange(toggleAmong(typeKeys, typeIds, type.id))} />
                    <span className={styles.personName}>{type.name}</span>
                    <span className={styles.dot} style={{ background: safeColor(type.color) }} aria-hidden />
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </PopoverButton>
  );
}
