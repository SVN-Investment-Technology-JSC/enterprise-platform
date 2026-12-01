'use client';

import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import type { CalendarRecurrenceFrequency } from '@enterprise-platform/contracts-calendar';
import type { EventForm, FormErrors, RecurrenceForm } from './event-form-model';
import { Field } from './fields';
import { FREQUENCY_OPTIONS, FREQUENCY_UNIT, WEEKDAY_CHOICES } from './reminder-options';
import styles from './event-form.module.css';
import ui from './calendar-ui.module.css';

/** Tab "Lịch lặp": không lặp, ngày, tuần (chọn thứ), tháng, năm; khoảng cách; kết thúc theo ngày hoặc số lần. */
export function EventFormRecurrenceTab({ form, errors, onChange }: { readonly form: EventForm; readonly errors: FormErrors; readonly onChange: (next: EventForm) => void }) {
  const recurrence = form.recurrence;
  const set = (patch: Partial<RecurrenceForm>) => onChange({ ...form, recurrence: { ...recurrence, ...patch } });
  const unit = FREQUENCY_UNIT[recurrence.frequency];
  const toggleDay = (value: number) =>
    set({ byWeekday: recurrence.byWeekday.includes(value) ? recurrence.byWeekday.filter((day) => day !== value) : [...recurrence.byWeekday, value] });

  const changeFrequency = (frequency: CalendarRecurrenceFrequency) => {
    const startDay = new Date(`${form.startDate}T00:00:00`).getDay();
    set({
      frequency,
      // Hằng tuần mà chưa chọn thứ nào thì mặc định thứ của ngày bắt đầu.
      byWeekday: frequency === 'WEEKLY' && recurrence.byWeekday.length === 0 && !Number.isNaN(startDay) ? [startDay] : recurrence.byWeekday,
    });
  };

  return (
    <div className={styles.tabPanel}>
      <Field label="Lặp lại">
        {() => (
          <SearchableSelect
            options={FREQUENCY_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
            value={recurrence.frequency}
            searchInDropdown
            hideDropdownSearch
            onChange={(value) => changeFrequency(value as CalendarRecurrenceFrequency)}
          />
        )}
      </Field>

      {recurrence.frequency === 'NONE' ? (
        <p className={ui.mutedText}>Lịch chỉ diễn ra một lần.</p>
      ) : (
        <>
          <Field label={`Lặp mỗi (${unit})`} error={errors.interval}>
            {(id) => <VnNumberInput id={id} className={ui.input} value={recurrence.interval} maxDecimals={0} onChange={(value) => set({ interval: value })} />}
          </Field>

          {recurrence.frequency === 'WEEKLY' ? (
            <Field label="Lặp vào các thứ" error={errors.byWeekday}>
              {() => (
                <div className={styles.weekdayRow} role="group" aria-label="Các thứ trong tuần">
                  {WEEKDAY_CHOICES.map((day) => (
                    <button
                      key={day.value}
                      type="button"
                      aria-pressed={recurrence.byWeekday.includes(day.value)}
                      title={day.full}
                      className={`${styles.weekdayBtn} ${recurrence.byWeekday.includes(day.value) ? styles.weekdayOn : ''}`}
                      onClick={() => toggleDay(day.value)}
                    >
                      {day.label}
                    </button>
                  ))}
                </div>
              )}
            </Field>
          ) : null}

          <fieldset className={styles.endGroup}>
            <legend className={ui.label}>Kết thúc</legend>
            <label className={styles.radioRow}>
              <input type="radio" name="recurrence-end" checked={recurrence.endKind === 'NEVER'} onChange={() => set({ endKind: 'NEVER' })} />
              <span>Không kết thúc (lặp tối đa 2 năm)</span>
            </label>
            <label className={styles.radioRow}>
              <input type="radio" name="recurrence-end" checked={recurrence.endKind === 'UNTIL'} onChange={() => set({ endKind: 'UNTIL' })} />
              <span>Vào ngày</span>
              <span className={styles.inlineControl}>
                <DatePickerInput height={36} allowClear={false} aria-label="Ngày kết thúc lặp" value={recurrence.until} min={form.startDate} disabled={recurrence.endKind !== 'UNTIL'} onChange={(value) => set({ until: value })} />
              </span>
            </label>
            {errors.until ? <p className={ui.fieldError}>{errors.until}</p> : null}
            <label className={styles.radioRow}>
              <input type="radio" name="recurrence-end" checked={recurrence.endKind === 'COUNT'} onChange={() => set({ endKind: 'COUNT' })} />
              <span>Sau</span>
              <span className={styles.inlineControl}>
                <VnNumberInput className={ui.input} aria-label="Số lần lặp" value={recurrence.count} maxDecimals={0} disabled={recurrence.endKind !== 'COUNT'} onChange={(value) => set({ count: value })} />
              </span>
              <span>lần</span>
            </label>
            {errors.count ? <p className={ui.fieldError}>{errors.count}</p> : null}
          </fieldset>
        </>
      )}
    </div>
  );
}
