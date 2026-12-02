'use client';

import type { CalendarAttendeeGroup } from '@enterprise-platform/contracts-calendar';
import { ChevronDown, UserPlus } from 'lucide-react';
import { useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { AttendeeGroupsPanel } from './attendee-groups-panel';
import { Chip, Field, Tabs } from './fields';
import { PeopleTree } from './people-tree';
import type { PeopleIndex } from './people-tree-model';
import { PopoverButton } from './popover';
import styles from './people-picker.module.css';
import ui from './calendar-ui.module.css';

type PickerTab = 'all' | 'groups';

/**
 * Ô chọn người theo cây: người đã chọn hiện thành chip bỏ được; nút "Thêm" mở bảng có tab "Tất cả" (cây đơn vị) và
 * "Nhóm người dùng" (nhóm lưu sẵn). `names` bổ sung tên cho người không còn trong cây (đang sửa lịch cũ).
 */
export function AttendeePicker({
  label,
  api,
  index,
  groups,
  value,
  locked,
  names,
  onChange,
  onGroupsChange,
}: {
  readonly label: string;
  readonly api: CalendarApi;
  readonly index: PeopleIndex | null;
  readonly groups: readonly CalendarAttendeeGroup[];
  readonly value: readonly string[];
  /** Người đã giữ vai trò khác trong cùng lịch. */
  readonly locked: ReadonlySet<string>;
  readonly names: Readonly<Record<string, string>>;
  readonly onChange: (next: string[]) => void;
  readonly onGroupsChange: (next: CalendarAttendeeGroup[]) => void;
}) {
  const [tab, setTab] = useState<PickerTab>('all');
  const nameOf = (id: string) => index?.byId.get(id)?.name ?? names[id] ?? 'Người dùng';
  const merge = (ids: readonly string[]) => onChange([...value, ...ids.filter((id) => !value.includes(id) && !locked.has(id))]);
  return (
    <Field label={label}>
      {(id) => (
        <div className={styles.pickerBox}>
          <div className={styles.chips} id={id} role="group" aria-label={label}>
            {value.length === 0 ? <span className={styles.placeholder}>Chưa chọn ai</span> : null}
            {value.map((userId) => (
              <Chip key={userId} label={nameOf(userId)} onRemove={() => onChange(value.filter((entry) => entry !== userId))} />
            ))}
          </div>
          <PopoverButton
            label={
              <>
                <UserPlus size={15} aria-hidden /> Thêm <ChevronDown size={14} aria-hidden />
              </>
            }
            buttonClassName={ui.btnGhostSm}
            panelClassName={styles.pickerPanel}
            width={760}
            placement="center"
            ariaLabel={`Thêm ${label.toLowerCase()}`}
          >
            {(close) => (
              <div className={styles.panelBody}>
                <Tabs
                  label="Nguồn chọn người"
                  value={tab}
                  onChange={setTab}
                  tabs={[
                    { id: 'all', label: 'Tất cả' },
                    { id: 'groups', label: 'Nhóm người dùng' },
                  ]}
                />
                {tab === 'all' ? (
                  index ? (
                    <PeopleTree index={index} selected={value} locked={locked} onChange={onChange} />
                  ) : (
                    <p className={styles.empty}>Đang tải danh sách người...</p>
                  )
                ) : (
                  <AttendeeGroupsPanel api={api} groups={groups} selected={value} onGroupsChange={onGroupsChange} onPick={merge} />
                )}
                <div className={styles.panelFoot}>
                  <span>Đã chọn {value.length} người</span>
                  <button type="button" className={styles.smallPrimary} onClick={close}>
                    Xong
                  </button>
                </div>
              </div>
            )}
          </PopoverButton>
        </div>
      )}
    </Field>
  );
}
