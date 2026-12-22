'use client';

import type { CalendarAttendeeGroup, CalendarRoom, CalendarSettings } from '@enterprise-platform/contracts-calendar';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { DatePickerInput, TimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Video } from 'lucide-react';
import { useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { AttendeePicker } from './attendee-picker';
import { assignRole, lockedForRole, meetingRoomRequest, shiftEndWithStart, type EventForm, type FormErrors } from './event-form-model';
import { CheckRow, Chip, Field, Notice } from './fields';
import type { PeopleIndex } from './people-tree-model';
import { conflictSummary, roomOptionLabel } from './room-model';
import styles from './event-form.module.css';
import ui from './calendar-ui.module.css';

const MODE_OPTIONS = [
  { value: 'OFFLINE', label: 'Trực tiếp' },
  { value: 'ONLINE', label: 'Trực tuyến' },
] as const;

/** Tab "Chi tiết lịch": loại, hình thức, thời gian, số người, công cụ, phòng họp và người tham gia. */
export function EventFormDetailTab({
  form,
  errors,
  settings,
  api,
  index,
  groups,
  names,
  canBookRooms,
  roomConflicts,
  onChange,
  onGroupsChange,
}: {
  readonly form: EventForm;
  readonly errors: FormErrors;
  readonly settings: CalendarSettings | null;
  readonly api: CalendarApi;
  readonly index: PeopleIndex | null;
  readonly groups: readonly CalendarAttendeeGroup[];
  readonly names: Readonly<Record<string, string>>;
  readonly canBookRooms: boolean;
  readonly roomConflicts: readonly { readonly title: string; readonly startAt: string; readonly endAt: string }[];
  readonly onChange: (next: EventForm) => void;
  readonly onGroupsChange: (next: CalendarAttendeeGroup[]) => void;
}) {
  const set = <K extends keyof EventForm>(key: K, value: EventForm[K]) => onChange({ ...form, [key]: value });
  const types = (settings?.eventTypes ?? []).filter((type) => type.active || type.id === form.typeId).sort((a, b) => a.sortOrder - b.sortOrder);
  const tools = (settings?.tools ?? []).filter((tool) => tool.active || form.toolIds.includes(tool.id)).sort((a, b) => a.sortOrder - b.sortOrder);
  const rooms: readonly CalendarRoom[] = (settings?.rooms ?? []).filter((room) => room.active || room.id === form.roomId).sort((a, b) => a.sortOrder - b.sortOrder);
  const toolName = (id: string) => settings?.tools.find((tool) => tool.id === id)?.name ?? 'Công cụ';
  const room = rooms.find((entry) => entry.id === form.roomId);
  const expectedOver = room?.capacity && Number(form.expected) > room.capacity;
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  /** Tạo phòng họp bằng link cho lịch Online rồi điền link vào ô (không mời ai: Lịch biểu tự báo người tham dự). */
  const createRoom = async () => {
    if (!api.createMeetingRoom || creatingRoom) return;
    const request = meetingRoomRequest(form);
    if ('error' in request) {
      setRoomError(request.error);
      return;
    }
    setRoomError(null);
    setCreatingRoom(true);
    try {
      const { url } = await api.createMeetingRoom(request);
      onChange({ ...form, onlineUrl: url });
    } catch (cause) {
      setRoomError(cause instanceof Error && cause.message ? cause.message : 'Không tạo được phòng họp.');
    } finally {
      setCreatingRoom(false);
    }
  };

  return (
    <div className={styles.tabPanel}>
      <div className={styles.grid2}>
        <Field label="Loại lịch">
          {() => (
            <SearchableSelect
              options={types.map((type) => ({ value: type.id, label: type.name }))}
              value={form.typeId}
              placeholder="Chọn loại lịch"
              emptyText="Không có loại lịch nào"
              clearable
              onChange={(value) => set('typeId', value)}
            />
          )}
        </Field>
        <Field label="Hình thức">
          {() => (
            <div className={styles.segmented} role="radiogroup" aria-label="Hình thức">
              {MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={form.mode === option.value}
                  className={`${styles.segment} ${form.mode === option.value ? styles.segmentActive : ''}`}
                  onClick={() => set('mode', option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </Field>
      </div>

      {form.mode === 'ONLINE' ? (
        <Field label="Đường dẫn họp trực tuyến" error={errors.onlineUrl ?? roomError ?? undefined} help="Bấm “Tạo phòng họp” để có link phòng họp của ERP, hoặc dán link họp bên ngoài.">
          {(id) => (
            <div className={styles.onlineRow}>
              <input id={id} className={ui.input} value={form.onlineUrl} placeholder="https://meet.example.com/..." inputMode="url" onChange={(event) => set('onlineUrl', event.target.value)} />
              {api.createMeetingRoom ? (
                <button type="button" className={ui.btnGhostSm} disabled={creatingRoom} onClick={() => void createRoom()}>
                  <Video size={15} aria-hidden /> {creatingRoom ? 'Đang tạo…' : 'Tạo phòng họp'}
                </button>
              ) : null}
            </div>
          )}
        </Field>
      ) : (
        <Field label="Địa điểm">
          {(id) => <input id={id} className={ui.input} value={form.location} placeholder="Phòng, tầng, địa chỉ..." maxLength={300} onChange={(event) => set('location', event.target.value)} />}
        </Field>
      )}

      <CheckRow label="Lịch diễn ra cả ngày" checked={form.allDay} onChange={(next) => set('allDay', next)} />
      <div className={styles.timeGrid}>
        <Field label="Ngày bắt đầu" error={errors.startDate} required>
          {(id) => (
            <DatePickerInput
              id={id}
              height={38}
              allowClear={false}
              value={form.startDate}
              onChange={(value) => onChange(shiftEndWithStart(form, value, form.startTime))}
            />
          )}
        </Field>
        {form.allDay ? null : (
          <Field label="Giờ bắt đầu" error={errors.startTime}>
            {() => <TimePickerInput height={38} allowTyping aria-label="Giờ bắt đầu" value={form.startTime} onChange={(value) => onChange(shiftEndWithStart(form, form.startDate, value))} />}
          </Field>
        )}
        <Field label="Ngày kết thúc" error={errors.endDate} required>
          {(id) => <DatePickerInput id={id} height={38} allowClear={false} value={form.endDate} min={form.startDate} onChange={(value) => set('endDate', value)} />}
        </Field>
        {form.allDay ? null : (
          <Field label="Giờ kết thúc" error={errors.endTime}>
            {() => <TimePickerInput height={38} allowTyping aria-label="Giờ kết thúc" value={form.endTime} onChange={(value) => set('endTime', value)} />}
          </Field>
        )}
      </div>

      <div className={styles.grid2}>
        <Field label="Số người dự kiến" error={errors.expected}>
          {(id) => <VnNumberInput id={id} className={ui.input} value={form.expected} maxDecimals={0} placeholder="Ví dụ 10" onChange={(value) => set('expected', value)} />}
        </Field>
        <Field label="Công cụ hỗ trợ">
          {() => (
            <div className={styles.multiBox}>
              <SearchableSelect
                options={tools.filter((tool) => !form.toolIds.includes(tool.id)).map((tool) => ({ value: tool.id, label: tool.name }))}
                value=""
                placeholder={tools.length === 0 ? 'Chưa có công cụ nào' : 'Thêm công cụ...'}
                emptyText="Không còn công cụ để thêm"
                onChange={(value) => value && set('toolIds', [...form.toolIds, value])}
              />
              <div className={styles.chipRow}>
                {form.toolIds.map((id) => (
                  <Chip key={id} label={toolName(id)} onRemove={() => set('toolIds', form.toolIds.filter((entry) => entry !== id))} />
                ))}
              </div>
            </div>
          )}
        </Field>
      </div>

      <Field label="Phòng họp" hint={canBookRooms ? undefined : 'Bạn chưa được phép đặt phòng họp.'}>
        {() => (
          <SearchableSelect
            options={rooms.map((entry) => ({ value: entry.id, label: roomOptionLabel(entry) }))}
            value={form.roomId}
            placeholder={rooms.length === 0 ? 'Chưa có phòng họp nào' : 'Không đặt phòng'}
            emptyText="Không tìm thấy phòng"
            clearable
            disabled={!canBookRooms && !form.roomId}
            onChange={(value) => set('roomId', value)}
          />
        )}
      </Field>
      {roomConflicts.length > 0 ? (
        <Notice kind="error">Phòng họp đã có lịch trùng giờ: {conflictSummary(roomConflicts)}. Hãy chọn giờ hoặc phòng khác.</Notice>
      ) : null}
      {expectedOver ? <Notice kind="warning">Số người dự kiến vượt sức chứa của phòng ({room?.capacity} chỗ).</Notice> : null}

      {form.isPrivate ? null : (
        <>
          <AttendeePicker label="Người chủ trì" api={api} index={index} groups={groups} value={form.hostIds} locked={lockedForRole(form, 'hostIds')} names={names} onChange={(ids) => onChange(assignRole(form, 'hostIds', ids))} onGroupsChange={onGroupsChange} />
          <AttendeePicker label="Người hỗ trợ" api={api} index={index} groups={groups} value={form.supportIds} locked={lockedForRole(form, 'supportIds')} names={names} onChange={(ids) => onChange(assignRole(form, 'supportIds', ids))} onGroupsChange={onGroupsChange} />
          <AttendeePicker label="Người tham gia" api={api} index={index} groups={groups} value={form.attendeeIds} locked={lockedForRole(form, 'attendeeIds')} names={names} onChange={(ids) => onChange(assignRole(form, 'attendeeIds', ids))} onGroupsChange={onGroupsChange} />
        </>
      )}
    </div>
  );
}
