'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import type { EventForm } from './event-form-model';
import { CheckRow, Chip, Field } from './fields';
import { REMINDER_PRESETS, reminderLabel } from './reminder-options';
import styles from './event-form.module.css';
import ui from './calendar-ui.module.css';

/** Tab "Nâng cao": nhắc trước nhiều mốc, gửi thông báo cho người tham gia, mô tả. */
export function EventFormAdvancedTab({ form, onChange }: { readonly form: EventForm; readonly onChange: (next: EventForm) => void }) {
  const set = <K extends keyof EventForm>(key: K, value: EventForm[K]) => onChange({ ...form, [key]: value });
  const available = REMINDER_PRESETS.filter((minutes) => !form.reminders.includes(minutes));
  const sorted = [...form.reminders].sort((a, b) => a - b);
  return (
    <div className={styles.tabPanel}>
      <Field label="Nhắc trước">
        {() => (
          <div className={styles.multiBox}>
            <SearchableSelect
              options={available.map((minutes) => ({ value: String(minutes), label: reminderLabel(minutes) }))}
              value=""
              placeholder="Thêm mốc nhắc..."
              emptyText="Không còn mốc để thêm"
              onChange={(value) => value !== '' && set('reminders', [...form.reminders, Number(value)])}
            />
            <div className={styles.chipRow}>
              {sorted.length === 0 ? <span className={ui.mutedText}>Không nhắc.</span> : null}
              {sorted.map((minutes) => (
                <Chip key={minutes} label={reminderLabel(minutes)} onRemove={() => set('reminders', form.reminders.filter((entry) => entry !== minutes))} />
              ))}
            </div>
          </div>
        )}
      </Field>
      {form.isPrivate ? null : (
        <CheckRow
          label="Gửi thông báo cho người tham gia"
          checked={form.notify}
          onChange={(next) => set('notify', next)}
          help="Người được mời nhận thông báo khi lịch được tạo, đổi hoặc huỷ."
        />
      )}
      <Field label="Mô tả">
        {(id) => <textarea id={id} className={ui.textarea} rows={5} maxLength={4000} value={form.description} placeholder="Nội dung, chương trình họp, tài liệu cần chuẩn bị..." onChange={(event) => set('description', event.target.value)} />}
      </Field>
    </div>
  );
}
