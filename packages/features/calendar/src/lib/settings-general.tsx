'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { TimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { parseHhmm } from './date-utils';
import { Chip, Field, Notice } from './fields';
import { REMINDER_PRESETS, reminderLabel } from './reminder-options';
import { useSettingsAction, type SettingsTabProps } from './settings-common';
import styles from './settings.module.css';
import ui from './calendar-ui.module.css';

const BOOKERS = [
  { value: 'everyone', label: 'Mọi người' },
  { value: 'managers', label: 'Chỉ người quản trị lịch' },
];

/** Cài đặt > Chung: nhắc trước mặc định, giờ đầu/cuối ngày của lưới tuần-ngày, ai được đặt phòng họp. */
export function SettingsGeneral({ api, settings, reload }: SettingsTabProps) {
  const { busy, error, run } = useSettingsAction(reload);
  const [reminders, setReminders] = useState<readonly number[]>(settings.defaultReminderMinutes);
  const [dayStart, setDayStart] = useState(settings.dayStart);
  const [dayEnd, setDayEnd] = useState(settings.dayEnd);
  const [everyone, setEveryone] = useState(settings.everyoneCanBookRooms);
  const [saved, setSaved] = useState(false);
  const rangeError = (parseHhmm(dayEnd) ?? 0) <= (parseHhmm(dayStart) ?? 0) ? 'Giờ cuối ngày phải sau giờ đầu ngày.' : '';
  const dirty =
    JSON.stringify([...reminders].sort()) !== JSON.stringify([...settings.defaultReminderMinutes].sort()) ||
    dayStart !== settings.dayStart ||
    dayEnd !== settings.dayEnd ||
    everyone !== settings.everyoneCanBookRooms;

  const save = async () => {
    const ok = await run(() => api.updateSettings({ defaultReminderMinutes: [...reminders].sort((a, b) => a - b), dayStart, dayEnd, everyoneCanBookRooms: everyone }));
    setSaved(ok);
  };
  return (
    <div className={styles.tab}>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {saved && !dirty ? <Notice>Đã lưu cài đặt chung.</Notice> : null}
      <div className={styles.editor}>
        <Field label="Nhắc trước mặc định" hint="Áp dụng cho lịch mới; người tạo vẫn đổi được.">
          {() => (
            <div className={styles.gearBox}>
              <SearchableSelect
                options={REMINDER_PRESETS.filter((minutes) => !reminders.includes(minutes)).map((minutes) => ({ value: String(minutes), label: reminderLabel(minutes) }))}
                value=""
                placeholder="Thêm mốc nhắc..."
                onChange={(value) => value !== '' && setReminders([...reminders, Number(value)])}
              />
              <div className={styles.chipRow}>
                {[...reminders].sort((a, b) => a - b).map((minutes) => (
                  <Chip key={minutes} label={reminderLabel(minutes)} onRemove={() => setReminders(reminders.filter((entry) => entry !== minutes))} />
                ))}
              </div>
            </div>
          )}
        </Field>
        <div className={styles.grid2}>
          <Field label="Giờ bắt đầu ngày làm việc" error={rangeError} hint="Điểm đầu của lưới tuần và ngày.">
            {() => <TimePickerInput height={38} allowTyping minuteStep={5} aria-label="Giờ bắt đầu ngày làm việc" value={dayStart} onChange={setDayStart} />}
          </Field>
          <Field label="Giờ kết thúc ngày làm việc">{() => <TimePickerInput height={38} allowTyping minuteStep={5} aria-label="Giờ kết thúc ngày làm việc" value={dayEnd} onChange={setDayEnd} />}</Field>
        </div>
        <Field label="Ai được đặt phòng họp">
          {() => <SearchableSelect options={BOOKERS} value={everyone ? 'everyone' : 'managers'} searchInDropdown hideDropdownSearch onChange={(value) => setEveryone(value === 'everyone')} />}
        </Field>
      </div>
      <div className={styles.saveRow}>
        <button type="button" className={ui.btnPrimary} disabled={busy || !dirty || Boolean(rangeError)} onClick={save}>
          {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
          Lưu cài đặt chung
        </button>
      </div>
    </div>
  );
}
