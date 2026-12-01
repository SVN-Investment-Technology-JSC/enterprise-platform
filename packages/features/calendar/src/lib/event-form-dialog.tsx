'use client';

import type { CalendarAttendeeGroup, CalendarEvent, CalendarRoomBooking, CalendarScope, CalendarSettings } from '@enterprise-platform/contracts-calendar';
import { Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { isRoomConflict, type CalendarApi } from './calendar-api';
import { Dialog, useDialogClose } from './dialog';
import { addDays, startOfDay, toIso } from './date-utils';
import { EventFormAdvancedTab } from './event-form-advanced-tab';
import { EventFormDetailTab } from './event-form-detail-tab';
import { emptyForm, formFromEvent, hasErrors, isFormDirty, toSaveRequest, validateForm, type EventForm, type FormDefaults, type FormErrors } from './event-form-model';
import { EventFormRecurrenceTab } from './event-form-recurrence-tab';
import { CheckRow, Field, Notice, Tabs } from './fields';
import { buildPeopleIndex, type PeopleIndex } from './people-tree-model';
import { conflictSummary, findRoomConflicts } from './room-model';
import styles from './event-form.module.css';
import ui from './calendar-ui.module.css';

type FormTab = 'detail' | 'recurrence' | 'advanced';

const PRIVATE_HELP = 'Chỉ mình bạn thấy lịch này. Lịch không mời ai và không ai khác, kể cả quản lý, xem được.';
const ANONYMOUS_HELP = 'Người không tham gia chỉ thấy khung giờ "Bận", không thấy tiêu đề và nội dung. Người tham gia vẫn thấy đầy đủ.';

function FormFooter({ busy, canSubmit, submitLabel, onSubmit }: { readonly busy: boolean; readonly canSubmit: boolean; readonly submitLabel: string; readonly onSubmit: () => void }) {
  const requestClose = useDialogClose();
  return (
    <>
      <button type="button" className={ui.btnGhost} onClick={requestClose} disabled={busy}>
        Huỷ
      </button>
      <button type="button" className={ui.btnPrimary} onClick={onSubmit} disabled={busy || !canSubmit}>
        {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
        {submitLabel}
      </button>
    </>
  );
}

/**
 * Popup "Tạo mới lịch" / "Sửa lịch" với ba tab: Chi tiết lịch, Lịch lặp, Nâng cao. Bấm ra ngoài là đóng; đã nhập dở thì hỏi
 * lại. Phòng họp được kiểm tra trùng giờ bằng danh sách đã đặt trước khi gửi, máy chủ vẫn là nơi quyết định cuối cùng.
 */
export function EventFormDialog({
  api,
  scope,
  settings,
  event,
  defaults,
  onSaved,
  onClose,
}: {
  readonly api: CalendarApi;
  readonly scope: CalendarScope;
  readonly settings: CalendarSettings | null;
  /** Có thì là sửa lịch này, không thì tạo mới theo `defaults`. */
  readonly event?: CalendarEvent | null;
  readonly defaults: FormDefaults;
  readonly onSaved: (saved: CalendarEvent) => void;
  readonly onClose: () => void;
}) {
  const [initial] = useState<EventForm>(() => (event ? formFromEvent(event) : emptyForm(scope.selfUserId, settings, defaults)));
  const [form, setForm] = useState<EventForm>(initial);
  const [tab, setTab] = useState<FormTab>('detail');
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  const [index, setIndex] = useState<PeopleIndex | null>(null);
  const [groups, setGroups] = useState<readonly CalendarAttendeeGroup[]>([]);
  const [bookings, setBookings] = useState<readonly CalendarRoomBooking[]>([]);

  const errors: FormErrors = useMemo(() => validateForm(form), [form]);
  const visibleErrors = showErrors ? errors : {};
  const dirty = isFormDirty(initial, form);
  const names = useMemo(() => Object.fromEntries((event?.attendees ?? []).map((entry) => [entry.userId, entry.name])), [event]);

  useEffect(() => {
    let active = true;
    api.peopleTree().then((tree) => active && setIndex(buildPeopleIndex(tree))).catch(() => undefined);
    api.attendeeGroups().then((list) => active && setGroups(list)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  const startIso = toIso(form.startDate, form.allDay ? '00:00' : form.startTime) ?? '';
  const endIso = toIso(form.endDate, form.allDay ? '23:59' : form.endTime) ?? '';
  useEffect(() => {
    if (!form.roomId || !startIso || !endIso || new Date(endIso) <= new Date(startIso)) {
      setBookings([]);
      return undefined;
    }
    let active = true;
    const timer = setTimeout(() => {
      const from = startOfDay(new Date(startIso)).toISOString();
      const to = addDays(startOfDay(new Date(endIso)), 1).toISOString();
      api.roomBookings(from, to, [form.roomId]).then((response) => active && setBookings(response.bookings)).catch(() => active && setBookings([]));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, form.roomId, startIso, endIso]);

  const conflicts = useMemo(() => findRoomConflicts(bookings, form.roomId, startIso, endIso, event?.id), [bookings, form.roomId, startIso, endIso, event?.id]);

  const submit = async () => {
    setShowErrors(true);
    if (hasErrors(errors)) {
      setTab('detail');
      if (errors.interval || errors.byWeekday || errors.until || errors.count) setTab('recurrence');
      return;
    }
    setBusy(true);
    setServerError('');
    try {
      const body = toSaveRequest(form);
      const saved = event ? await api.updateEvent(event.id, body) : await api.createEvent(body);
      onSaved(saved);
    } catch (cause) {
      if (isRoomConflict(cause) && cause.conflicts?.length) {
        setServerError(`${cause.message || 'Phòng họp đã có lịch trùng giờ.'} Trùng với: ${conflictSummary(cause.conflicts)}.`);
      } else setServerError(cause instanceof Error ? cause.message : 'Không lưu được lịch. Vui lòng thử lại.');
      setTab('detail');
    } finally {
      setBusy(false);
    }
  };

  const patch = (next: EventForm) => setForm(next.isPrivate ? { ...next, isAnonymous: false } : next);
  return (
    <Dialog
      title={event ? 'Sửa lịch' : 'Tạo mới lịch'}
      subtitle={event && event.recurrence.frequency !== 'NONE' ? 'Lịch lặp: thay đổi áp dụng cho cả chuỗi.' : undefined}
      size="lg"
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={<FormFooter busy={busy} canSubmit={conflicts.length === 0} submitLabel={event ? 'Lưu thay đổi' : 'Tạo lịch'} onSubmit={submit} />}
    >
      <div className={styles.form}>
        <Field label="Tiêu đề" error={visibleErrors.title} required>
          {(id) => <input id={id} className={`${ui.input} ${styles.titleInput}`} value={form.title} maxLength={220} autoFocus placeholder="Nhập tiêu đề lịch" onChange={(e) => patch({ ...form, title: e.target.value })} />}
        </Field>
        <div className={styles.flags}>
          <CheckRow label="Lịch của riêng bạn" checked={form.isPrivate} onChange={(next) => patch({ ...form, isPrivate: next })} help={PRIVATE_HELP} />
          <CheckRow label="Lịch ẩn danh" checked={form.isAnonymous} disabled={form.isPrivate} onChange={(next) => patch({ ...form, isAnonymous: next })} help={ANONYMOUS_HELP} />
        </div>
        <Tabs
          label="Nhóm thông tin của lịch"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'detail', label: 'Chi tiết lịch' },
            { id: 'recurrence', label: 'Lịch lặp' },
            { id: 'advanced', label: 'Nâng cao' },
          ]}
        />
        {serverError ? <Notice kind="error">{serverError}</Notice> : null}
        {tab === 'detail' ? (
          <EventFormDetailTab
            form={form}
            errors={visibleErrors}
            settings={settings}
            api={api}
            index={index}
            groups={groups}
            names={names}
            canBookRooms={scope.canBookRooms}
            roomConflicts={conflicts}
            onChange={patch}
            onGroupsChange={(next) => setGroups(next)}
          />
        ) : tab === 'recurrence' ? (
          <EventFormRecurrenceTab form={form} errors={visibleErrors} onChange={patch} />
        ) : (
          <EventFormAdvancedTab form={form} onChange={patch} />
        )}
      </div>
    </Dialog>
  );
}
