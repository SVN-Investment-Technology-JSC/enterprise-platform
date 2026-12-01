'use client';

import { CALENDAR_FEED_SOURCES, CALENDAR_SOURCE_LABEL, type CalendarFeedSetting } from '@enterprise-platform/contracts-calendar';
import { Notice } from './fields';
import { ColorInput, useSettingsAction, type SettingsTabProps } from './settings-common';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

const FEED_HINT: Readonly<Record<string, string>> = {
  LEAVE: 'Đơn nghỉ phép đã duyệt trong HRM.',
  TRIP: 'Đơn công tác đã duyệt trong HRM.',
  BIRTHDAY: 'Sinh nhật nhân viên theo hồ sơ HRM.',
  HOLIDAY: 'Ngày lễ theo lịch nghỉ lễ của HRM.',
};

/** Cài đặt > Nguồn tự động: bật/tắt và đổi màu Nghỉ phép, Công tác, Sinh nhật, Ngày lễ. Lưu ngay khi đổi. */
export function SettingsFeeds({ api, settings, reload }: SettingsTabProps) {
  const { busy, error, run } = useSettingsAction(reload);
  const current = (source: CalendarFeedSetting['source']): CalendarFeedSetting => settings.feeds.find((feed) => feed.source === source) ?? { source, enabled: true, color: '#64748b' };
  const update = (source: CalendarFeedSetting['source'], patch: Partial<CalendarFeedSetting>) =>
    run(() => api.updateSettings({ feeds: CALENDAR_FEED_SOURCES.map((entry) => (entry === source ? { ...current(entry), ...patch } : current(entry))) }));
  return (
    <div className={styles.tab}>
      <p className={ui.mutedText}>Những nguồn này tự lấy từ HRM, không cần nhập tay. Tắt nguồn nào thì nguồn đó không hiện trên lịch của mọi người.</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ul className={styles.feedList}>
        {CALENDAR_FEED_SOURCES.map((source) => {
          const feed = current(source);
          return (
            <li key={source} className={styles.feedRow}>
              <label className={ui.checkRow}>
                <input type="checkbox" checked={feed.enabled} disabled={busy} onChange={(event) => update(source, { enabled: event.target.checked })} />
                <span>{CALENDAR_SOURCE_LABEL[source]}</span>
              </label>
              <span className={ui.mutedText}>{FEED_HINT[source]}</span>
              <ColorInput label={`Màu ${CALENDAR_SOURCE_LABEL[source]}`} value={feed.color} onChange={(color) => update(source, { color })} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
