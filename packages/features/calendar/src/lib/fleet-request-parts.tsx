'use client';

import type { CalendarFleetRequest, CalendarPeopleTree, FleetRequestPriority } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useMemo } from 'react';
import { Chip } from './fields';
import { displayStatus, priorityLabel, priorityTone, statusTone, type Tone } from './fleet-request-model';
import ui from './calendar-ui.module.css';
import styles from './event-form.module.css';
import parts from './fleet-requests.module.css';

const TONE_CLASS: Readonly<Record<Tone, string>> = {
  neutral: '',
  info: parts.toneInfo as string,
  success: parts.toneSuccess as string,
  warning: parts.toneWarning as string,
  danger: parts.toneDanger as string,
};

/** Nhãn trạng thái của đăng ký (Chờ duyệt, Đã duyệt, Từ chối, Cần chỉnh sửa, Đã huỷ). */
export function StatusBadge({ request }: { readonly request: Pick<CalendarFleetRequest, 'status' | 'dispatch'> }) {
  return <span className={`${parts.badge} ${TONE_CLASS[statusTone(request)]}`}>{displayStatus(request)}</span>;
}

export function PriorityBadge({ priority }: { readonly priority: FleetRequestPriority }) {
  return <span className={`${parts.badge} ${TONE_CLASS[priorityTone(priority)]}`}>{priorityLabel(priority)}</span>;
}

/** Chọn nhiều người từ danh sách của công ty: ô chọn thêm và các chip đã chọn. */
export function PeoplePick({ people, value, placeholder, disabled, onChange }: { readonly people: CalendarPeopleTree['people']; readonly value: readonly string[]; readonly placeholder: string; readonly disabled?: boolean; readonly onChange: (next: string[]) => void }) {
  const byId = useMemo(() => new Map(people.map((person) => [person.userId, person])), [people]);
  const pickable = people.filter((person) => !value.includes(person.userId));
  return (
    <div>
      {disabled ? null : (
        <SearchableSelect
          options={pickable.map((person) => ({ value: person.userId, label: [person.name, person.positionName].filter(Boolean).join(' · ') }))}
          value=""
          placeholder={placeholder}
          searchPlaceholder="Tìm người"
          emptyText="Không còn ai để chọn"
          onChange={(next) => next && onChange([...value, next])}
        />
      )}
      <div className={styles.chipRow}>
        {value.map((id) => (
          <Chip key={id} label={byId.get(id)?.name ?? 'Người dùng'} onRemove={disabled ? undefined : () => onChange(value.filter((entry) => entry !== id))} />
        ))}
        {disabled && value.length === 0 ? <span className={ui.mutedText}>Không có.</span> : null}
      </div>
    </div>
  );
}

