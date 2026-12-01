'use client';

import type { CalendarEvent, CalendarResponse, CalendarScope, CalendarSettings } from '@enterprise-platform/contracts-calendar';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { CalendarClock, ExternalLink, Loader2, MapPin, Pencil, Trash2, Users, Video } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { Dialog, Drawer } from './dialog';
import { isRecurring, occurrenceRange, rangeText, recurrenceSummary, RESPONSE_LABEL, ROLE_LABEL } from './event-detail-model';
import { formatDateOf } from './date-utils';
import { Notice } from './fields';
import { reminderLabel } from './reminder-options';
import { safeColor, safeHttpUrl } from './item-view';
import styles from './event-detail.module.css';
import ui from './calendar-ui.module.css';

const RESPONSES: readonly { readonly value: CalendarResponse; readonly label: string }[] = [
  { value: 'ACCEPTED', label: 'Tham gia' },
  { value: 'TENTATIVE', label: 'Có thể' },
  { value: 'DECLINED', label: 'Từ chối' },
];

function DeleteChoiceDialog({ occurrenceStart, busy, onConfirm, onClose }: { readonly occurrenceStart: string | null; readonly busy: boolean; readonly onConfirm: (scope: 'one' | 'all') => void; readonly onClose: () => void }) {
  const [choice, setChoice] = useState<'one' | 'all'>(occurrenceStart ? 'one' : 'all');
  return (
    <Dialog
      title="Xoá lịch lặp"
      subtitle="Đây là lịch lặp. Chọn phạm vi cần xoá."
      size="sm"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={ui.btnGhost} onClick={onClose} disabled={busy}>
            Huỷ
          </button>
          <button type="button" className={ui.btnDanger} onClick={() => onConfirm(choice)} disabled={busy}>
            {busy ? <Loader2 size={16} className={ui.spin} aria-hidden /> : null}
            Xoá
          </button>
        </>
      }
    >
      <div className={styles.choices} role="radiogroup" aria-label="Phạm vi xoá">
        {occurrenceStart ? (
          <label className={styles.choice}>
            <input type="radio" name="delete-scope" checked={choice === 'one'} onChange={() => setChoice('one')} />
            <span>Chỉ lần này ({formatDateOf(new Date(occurrenceStart))})</span>
          </label>
        ) : null}
        <label className={styles.choice}>
          <input type="radio" name="delete-scope" checked={choice === 'all'} onChange={() => setChoice('all')} />
          <span>Cả chuỗi lặp</span>
        </label>
      </div>
    </Dialog>
  );
}

/**
 * Ngăn chi tiết lịch (trượt từ phải): xem, sửa, xoá (một lần lặp hoặc cả chuỗi), phản hồi Tham gia / Có thể / Từ chối, mở
 * đường dẫn họp trực tuyến. Mở được từ lưới lịch hoặc liên kết thông báo `?event=<id>&at=<lần lặp>`.
 */
export function EventDetailPanel({
  api,
  scope,
  settings,
  eventId,
  occurrenceStart,
  reloadKey,
  onClose,
  onLoaded,
  onEdit,
  onChanged,
}: {
  readonly api: CalendarApi;
  readonly scope: CalendarScope;
  readonly settings: CalendarSettings | null;
  readonly eventId: string;
  readonly occurrenceStart: string | null;
  /** Đổi giá trị này để tải lại (sau khi sửa). */
  readonly reloadKey: number;
  readonly onClose: () => void;
  /** Gọi mỗi khi tải xong lịch (kể cả sau khi sửa). */
  readonly onLoaded?: (event: CalendarEvent) => void;
  readonly onEdit: (event: CalendarEvent) => void;
  /** Đã xoá hoặc phản hồi: lưới cần tải lại. */
  readonly onChanged: (deleted: boolean) => void;
}) {
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState('');
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    let active = true;
    setError('');
    api
      .event(eventId)
      .then((loaded) => {
        if (!active) return;
        setEvent(loaded);
        onLoadedRef.current?.(loaded);
      })
      .catch((cause) => active && setError(cause instanceof Error ? cause.message : 'Không tải được lịch.'));
    return () => {
      active = false;
    };
  }, [api, eventId, reloadKey]);

  const respond = async (response: CalendarResponse) => {
    setBusy(true);
    setActionError('');
    try {
      await api.respond(eventId, response);
      setEvent(await api.event(eventId));
      onChanged(false);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Không gửi được phản hồi.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (target: 'one' | 'all') => {
    setBusy(true);
    setActionError('');
    try {
      await api.deleteEvent(eventId, target === 'one' ? occurrenceStart : null);
      onChanged(true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'Không xoá được lịch.');
      setDeleting(false);
    } finally {
      setBusy(false);
    }
  };

  const mine = event?.attendees.find((entry) => entry.userId === scope.selfUserId);
  const link = event ? safeHttpUrl(event.onlineUrl) : null;
  const toolNames = event ? event.toolIds.map((id) => settings?.tools.find((tool) => tool.id === id)?.name).filter(Boolean) : [];
  const recurring = event ? isRecurring(event) : false;

  return (
    <>
      <Drawer
        onClose={onClose}
        title={
          event ? (
            <div className={styles.titleBox}>
              <span className={styles.titleDot} style={{ background: safeColor(event.color) }} aria-hidden />
              <div>
                <h2 className={styles.title}>{event.title}</h2>
                <p className={styles.sub}>{[event.typeName, event.isPrivate ? 'Lịch của riêng bạn' : null, event.isAnonymous ? 'Lịch ẩn danh' : null].filter(Boolean).join(' - ') || 'Lịch'}</p>
              </div>
            </div>
          ) : (
            <h2 className={styles.title}>Chi tiết lịch</h2>
          )
        }
        actions={
          event?.canEdit ? (
            <>
              {recurring ? (
                <button type="button" className={ui.btnDangerGhost} onClick={() => setDeleting(true)} disabled={busy}>
                  <Trash2 size={16} aria-hidden /> Xoá
                </button>
              ) : (
                <Popconfirm title="Xoá lịch này?" description="Người tham gia sẽ không còn thấy lịch này." okText="Xoá" cancelText="Huỷ" okType="danger" placement="top-start" onConfirm={() => remove('all')}>
                  <button type="button" className={ui.btnDangerGhost} disabled={busy}>
                    <Trash2 size={16} aria-hidden /> Xoá
                  </button>
                </Popconfirm>
              )}
              <button type="button" className={ui.btnPrimary} onClick={() => onEdit(event)} disabled={busy}>
                <Pencil size={16} aria-hidden /> Sửa
              </button>
            </>
          ) : undefined
        }
      >
        {error ? <Notice kind="error">{error}</Notice> : null}
        {!event && !error ? (
          <p className={styles.loading}>
            <Loader2 size={16} className={ui.spin} aria-hidden /> Đang tải...
          </p>
        ) : null}
        {event ? (
          <div className={styles.body}>
            {actionError ? <Notice kind="error">{actionError}</Notice> : null}
            <section className={styles.row}>
              <CalendarClock size={17} aria-hidden />
              <div>
                <p>{rangeText(occurrenceRange(event, occurrenceStart), event.allDay)}</p>
                <p className={styles.muted}>{recurrenceSummary(event.recurrence)}</p>
              </div>
            </section>
            {event.mode === 'ONLINE' ? (
              <section className={styles.row}>
                <Video size={17} aria-hidden />
                <div>
                  <p>Họp trực tuyến</p>
                  {link ? (
                    <a className={styles.joinLink} href={link} target="_blank" rel="noopener noreferrer">
                      Mở đường dẫn họp <ExternalLink size={14} aria-hidden />
                    </a>
                  ) : (
                    <p className={styles.muted}>Chưa có đường dẫn họp.</p>
                  )}
                </div>
              </section>
            ) : event.location || event.roomName ? (
              <section className={styles.row}>
                <MapPin size={17} aria-hidden />
                <div>
                  <p>{[event.roomName, event.location].filter(Boolean).join(' - ')}</p>
                </div>
              </section>
            ) : null}
            {event.mode === 'ONLINE' && event.roomName ? (
              <section className={styles.row}>
                <MapPin size={17} aria-hidden />
                <p>{event.roomName}</p>
              </section>
            ) : null}
            {toolNames.length > 0 || event.expectedAttendees ? (
              <section className={styles.rowText}>
                {event.expectedAttendees ? <p>Số người dự kiến: {event.expectedAttendees}</p> : null}
                {toolNames.length > 0 ? <p>Công cụ hỗ trợ: {toolNames.join(', ')}</p> : null}
              </section>
            ) : null}
            {event.reminderMinutes.length > 0 ? (
              <section className={styles.rowText}>
                <p>Nhắc: {[...event.reminderMinutes].sort((a, b) => a - b).map(reminderLabel).join(', ')}</p>
              </section>
            ) : null}
            {event.description ? <section className={styles.description}>{event.description}</section> : null}

            {mine ? (
              <section aria-label="Phản hồi của bạn" className={styles.respond}>
                <p className={styles.sectionTitle}>
                  Phản hồi của bạn: <strong>{RESPONSE_LABEL[mine.response]}</strong>
                </p>
                <div className={styles.respondBtns}>
                  {RESPONSES.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={`${styles.respondBtn} ${mine.response === option.value ? styles.respondOn : ''}`}
                      aria-pressed={mine.response === option.value}
                      disabled={busy}
                      onClick={() => respond(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            <section>
              <p className={styles.sectionTitle}>
                <Users size={16} aria-hidden /> Người tham gia ({event.attendees.length})
              </p>
              {event.attendees.length === 0 ? <p className={styles.muted}>Chưa mời ai.</p> : null}
              <ul className={styles.people}>
                {event.attendees.map((person) => (
                  <li key={`${person.userId}:${person.role}`}>
                    <span>{person.name}</span>
                    <span className={styles.muted}>{ROLE_LABEL[person.role]}</span>
                    <span className={`${styles.badge} ${styles[`resp${person.response}`]}`}>{RESPONSE_LABEL[person.response]}</span>
                  </li>
                ))}
              </ul>
            </section>
            <p className={styles.muted}>Tạo bởi {event.createdByName}</p>
          </div>
        ) : null}
      </Drawer>
      {deleting && event ? <DeleteChoiceDialog occurrenceStart={occurrenceStart} busy={busy} onConfirm={remove} onClose={() => setDeleting(false)} /> : null}
    </>
  );
}
