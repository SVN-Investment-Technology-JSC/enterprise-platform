'use client';

import {
  CONNECT_EVENT_REMINDER_PRESETS,
  CONNECT_GROUP_EVENT_SYSTEM_EVENT,
  CONNECT_GROUP_EVENT_TYPE_LABELS,
  CONNECT_GROUP_EVENT_TYPES,
  CONNECT_RSVP_LABELS,
  type ConnectGroupEventType,
  type ConnectGroupEventView,
  type ConnectRsvp,
  type SaveGroupEventBody,
} from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Cake, Calendar, Clock, Gift, Handshake, HelpCircle, MapPin, PartyPopper, Plane, Plus, ThumbsDown, ThumbsUp, Utensils, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConnectRealtime } from './connect-realtime';
import { groupW3Api, shortName, type ConnectSide } from './w3-api';
import { errorText, sideClass, W3Check, W3Sheet } from './w3-parts';
import w3 from './w3.module.css';

const RSVPS: readonly ConnectRsvp[] = ['yes', 'maybe', 'no'];

/** Tên biểu tượng (kebab) của sự kiện/RSVP → icon Lucide; dùng chung cho thẻ sự kiện và vùng Cá nhân. */
const EVENT_ICONS: Readonly<Record<string, LucideIcon>> = {
  cake: Cake,
  handshake: Handshake,
  utensils: Utensils,
  plane: Plane,
  calendar: Calendar,
  gift: Gift,
  plus: Plus,
  'party-popper': PartyPopper,
  'thumbs-up': ThumbsUp,
  'help-circle': HelpCircle,
  'thumbs-down': ThumbsDown,
};

/** Vẽ icon sự kiện từ TÊN (kebab) do máy chủ / hằng số nhãn cung cấp; tên lạ (hoặc rỗng) thì không vẽ gì. */
export function GroupEventIcon({ name, size = 14 }: { readonly name: string; readonly size?: number }) {
  const Icon = EVENT_ICONS[name];
  return Icon ? <Icon size={size} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> : null;
}

/** Tin hệ thống là thẻ sự kiện (`systemEvent = { type: 'group.event', eventId }`): trả mã sự kiện, không phải thì null. */
export function groupEventIdOf(message: { readonly kind?: string; readonly systemEvent?: unknown }): string | null {
  const event = message.systemEvent as { type?: unknown; eventId?: unknown } | null | undefined;
  return message.kind === 'system' && event?.type === CONNECT_GROUP_EVENT_SYSTEM_EVENT && typeof event.eventId === 'string' ? event.eventId : null;
}

/** "24/02" của ngày `YYYY-MM-DD` (không lệch múi giờ). */
const dayOf = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
/** Ngày của lần kế tiếp (lặp hàng năm) theo giờ Việt Nam. */
const nextDay = (event: ConnectGroupEventView) => (event.nextAt ? new Date(Date.parse(event.nextAt) + 7 * 3_600_000).toISOString().slice(0, 10) : event.date);

/** Nội dung thẻ sự kiện (màn 22): tên, ngày · giờ, địa điểm, người tạo · nhắc, RSVP, gom quà. Dùng trong chat và lịch nhóm. */
export function GroupEventCardView({ event, onRsvp, onContribute, busy }: { readonly event: ConnectGroupEventView; readonly onRsvp?: (response: ConnectRsvp | null) => void; readonly onContribute?: (value: boolean) => void; readonly busy?: boolean }) {
  const pink = event.type === 'birthday';
  const cancelled = Boolean(event.cancelledAt);
  return (
    <div className={`${w3.card} ${pink ? w3.cardPink : ''}`} style={{ maxWidth: '100%' }} aria-label={`Sự kiện ${event.title}`}>
      <span>
        <b><GroupEventIcon name={event.icon} /> {event.title}</b>
        {pink ? <> · {dayOf(nextDay(event))}</> : null}
        {cancelled ? <span className={w3.mut}> (đã huỷ)</span> : null}
      </span>
      {!pink ? <span><Calendar size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> <b>{dayOf(nextDay(event))}</b>{event.timeLabel ? <> · <Clock size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {event.timeLabel}</> : null}</span> : null}
      {event.place ? <span><MapPin size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {event.place}</span> : null}
      <span className={w3.mut}>
        {pink
          ? [event.repeatYearly ? 'Lặp hàng năm' : null, event.reminderLabel ? `nhắc ${event.reminderLabel}` : null].filter(Boolean).join(' · ')
          : [`Tạo bởi ${shortName(event.createdBy.name)}`, event.reminderLabel ? `Nhắc ${event.reminderLabel}` : null, !pink && event.repeatYearly ? 'Lặp hàng năm' : null].filter(Boolean).join(' · ')}
      </span>
      {event.rsvpEnabled && !cancelled ? (
        <>
          <span style={{ margin: '4px 0 0' }}>
            <b><GroupEventIcon name={CONNECT_RSVP_LABELS.yes.icon} /> {CONNECT_RSVP_LABELS.yes.label} {event.rsvp.yes}</b> · <GroupEventIcon name={CONNECT_RSVP_LABELS.maybe.icon} /> {CONNECT_RSVP_LABELS.maybe.label} {event.rsvp.maybe} · <GroupEventIcon name={CONNECT_RSVP_LABELS.no.icon} /> {CONNECT_RSVP_LABELS.no.label} {event.rsvp.no}
          </span>
          {onRsvp ? (
            <span className={w3.rsvp} role="group" aria-label="Trả lời tham gia">
              {RSVPS.map((r) => (
                <button key={r} type="button" className={`${w3.textBtn} ${event.rsvp.mine === r ? w3.rsvpOn : ''}`} aria-pressed={event.rsvp.mine === r} disabled={busy} onClick={() => onRsvp(event.rsvp.mine === r ? null : r)}>
                  [{CONNECT_RSVP_LABELS[r].label}]
                </button>
              ))}
            </span>
          ) : null}
        </>
      ) : null}
      {event.contributionEnabled && !cancelled ? (
        <span className={w3.inline}>
          <Gift size={14} aria-hidden="true" /> Gom quà: {event.contribution.count}/{event.contribution.total} đã góp
          {onContribute ? <button type="button" className={w3.textBtn} disabled={busy} aria-pressed={event.contribution.mine} onClick={() => onContribute(!event.contribution.mine)}>{event.contribution.mine ? '[Bỏ đánh dấu]' : '[Tôi đã góp]'}</button> : null}
        </span>
      ) : null}
    </div>
  );
}

/** Một sự kiện đang hiển thị: tải, RSVP, góp quà; tự làm mới khi có tín hiệu realtime (người khác trả lời). */
function useGroupEvent(side: ConnectSide, conversationId: string, eventId: string) {
  const api = useMemo(() => groupW3Api(side), [side]);
  const [event, setEvent] = useState<ConnectGroupEventView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api.event(conversationId, eventId).then((value) => { setEvent(value); setError(undefined); }).catch((cause: unknown) => setError(errorText(cause, 'Không tải được sự kiện.')));
  }, [api, conversationId, eventId]);
  useEffect(() => load(), [load]);
  useConnectRealtime(side, load, 60_000, conversationId);
  const act = (work: Promise<ConnectGroupEventView>) => {
    setBusy(true);
    work.then(setEvent).catch((cause: unknown) => setError(errorText(cause, 'Không lưu được.'))).finally(() => setBusy(false));
  };
  return {
    event, error, busy,
    rsvp: (response: ConnectRsvp | null) => act(api.rsvp(conversationId, eventId, response)),
    contribute: (value: boolean) => act(api.contribute(conversationId, eventId, value)),
  };
}

/** Thẻ sự kiện trong khung chat (tin hệ thống `group.event`); chưa tải được thì hiện chữ dự phòng của tin. */
export function GroupEventCard({ side, conversationId, eventId, fallback }: { readonly side: ConnectSide; readonly conversationId: string; readonly eventId: string; readonly fallback: string }) {
  const { event, error, busy, rsvp, contribute } = useGroupEvent(side, conversationId, eventId);
  return (
    <div className={`${sideClass(side)} ${w3.eventCard}`} data-event-id={eventId}>
      {event ? <GroupEventCardView event={event} onRsvp={rsvp} onContribute={contribute} busy={busy} /> : <div className={w3.card}>{fallback}</div>}
      {error && event ? <p className={w3.err} role="alert">{error}</p> : null}
    </div>
  );
}

const PRESET_DEFAULT = CONNECT_EVENT_REMINDER_PRESETS[0];

/** Màn 23 "Sự kiện mới" (và sửa): loại, tên, ngày, thời gian, địa điểm, lặp hàng năm, cho phép RSVP, nhắc, gom quỹ (chỉ đánh dấu ai đã góp, không xử lý tiền). */
export function GroupEventForm({ side, conversationId, initial, onSaved, onClose }: {
  readonly side: ConnectSide;
  readonly conversationId: string;
  readonly initial?: ConnectGroupEventView;
  readonly onSaved: (event: ConnectGroupEventView) => void;
  readonly onClose: () => void;
}) {
  const api = useMemo(() => groupW3Api(side), [side]);
  const [type, setType] = useState<ConnectGroupEventType>(initial?.type ?? 'birthday');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [date, setDate] = useState(initial?.date ?? '');
  const [timeLabel, setTimeLabel] = useState(initial?.timeLabel ?? '');
  const [place, setPlace] = useState(initial?.place ?? '');
  const [repeatYearly, setRepeatYearly] = useState(initial?.repeatYearly ?? type === 'birthday');
  const [rsvpEnabled, setRsvpEnabled] = useState(initial?.rsvpEnabled ?? true);
  const presetOf = (minutes: readonly number[]) => CONNECT_EVENT_REMINDER_PRESETS.find((p) => p.minutes.length === minutes.length && p.minutes.every((m) => minutes.includes(m)))?.key ?? PRESET_DEFAULT.key;
  const [remind, setRemind] = useState(initial ? initial.reminderMinutes.length > 0 : true);
  const [preset, setPreset] = useState(initial ? presetOf(initial.reminderMinutes) : PRESET_DEFAULT.key);
  const [contribution, setContribution] = useState(initial?.contributionEnabled ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    if (busy || !title.trim() || !date) return;
    setBusy(true);
    setError(undefined);
    const body: SaveGroupEventBody = {
      type, title: title.trim(), date, timeLabel: timeLabel.trim() || null, place: place.trim() || null, repeatYearly, rsvpEnabled,
      reminderMinutes: remind ? [...(CONNECT_EVENT_REMINDER_PRESETS.find((p) => p.key === preset) ?? PRESET_DEFAULT).minutes] : [], contributionEnabled: contribution,
    };
    try {
      onSaved(initial ? await api.updateEvent(conversationId, initial.id, body) : await api.createEvent(conversationId, body));
      onClose();
    } catch (cause) {
      setError(errorText(cause, 'Không lưu được sự kiện.'));
      setBusy(false);
    }
  };
  return (
    <W3Sheet side={side} label={initial ? 'Sửa sự kiện' : 'Sự kiện mới'} title={initial ? 'Sửa sự kiện' : 'Sự kiện mới'} onClose={onClose}
      action={<button type="button" disabled={busy || !title.trim() || !date} onClick={() => void submit()}>{busy ? 'Đang đăng…' : initial ? 'Lưu' : 'Đăng'}</button>}>
      <span className={w3.label}>Loại</span>
      <div className={w3.chips} role="group" aria-label="Loại sự kiện">
        {CONNECT_GROUP_EVENT_TYPES.map((t) => (
          <button key={t} type="button" className={w3.chip} aria-pressed={type === t} onClick={() => { setType(t); if (!initial && t === 'birthday') setRepeatYearly(true); }}>
            <GroupEventIcon name={CONNECT_GROUP_EVENT_TYPE_LABELS[t].icon} /> {CONNECT_GROUP_EVENT_TYPE_LABELS[t].label}
          </button>
        ))}
      </div>
      <label className={w3.label}>Tên sự kiện<input className={w3.input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Gặp mặt lớp 12A" /></label>
      <label className={w3.label}>Ngày<input className={w3.input} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className={w3.label}>Thời gian<input className={w3.input} value={timeLabel} onChange={(e) => setTimeLabel(e.target.value)} maxLength={60} placeholder="Buổi sáng – 08:30" /></label>
      <label className={w3.label}>Địa điểm<input className={w3.input} value={place} onChange={(e) => setPlace(e.target.value)} maxLength={200} placeholder="Nhà hàng Hương Sen, Q.1" /></label>
      <div className={w3.inline} style={{ gap: 14 }}>
        <W3Check checked={repeatYearly} onChange={setRepeatYearly}>Lặp hàng năm</W3Check>
        <W3Check checked={rsvpEnabled} onChange={setRsvpEnabled}>Cho phép RSVP</W3Check>
      </div>
      <div className={w3.inline}>
        <W3Check checked={remind} onChange={setRemind}>Nhắc:</W3Check>
        <SearchableSelect
          style={{ display: 'inline-flex', width: 200, verticalAlign: 'middle' }}
          height={30}
          dropdownMinWidth={200}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={CONNECT_EVENT_REMINDER_PRESETS.map((p) => ({ value: p.key, label: p.label }))}
          value={preset}
          disabled={!remind}
          onChange={(v) => setPreset(v)}
        />
      </div>
      <W3Check checked={contribution} onChange={setContribution}>Gom quỹ / chia tiền</W3Check>
      {contribution ? <span className={w3.mut}>Mỗi người tự đánh dấu “đã góp”; ứng dụng không giữ hay chuyển tiền.</span> : null}
      <p className={w3.mut}>Sự kiện hiện ở lịch nhóm (<Calendar size={13} aria-hidden="true" style={{ verticalAlign: 'middle' }} />) của từng thành viên; nhắc được gửi tới mọi thành viên (trừ người trả lời “Không”).</p>
      {error ? <p className={w3.err} role="alert">{error}</p> : null}
    </W3Sheet>
  );
}

/** 📅 Lịch nhóm: sự kiện sắp tới (gần nhất trước), RSVP ngay trên thẻ, "＋ Tạo sự kiện mới", sửa/huỷ (người tạo, trưởng/phó). */
export function GroupCalendarSheet({ side, conversationId, groupTitle, canCreate, onClose }: { readonly side: ConnectSide; readonly conversationId: string; readonly groupTitle: string; readonly canCreate: boolean; readonly onClose: () => void }) {
  const api = useMemo(() => groupW3Api(side), [side]);
  const [events, setEvents] = useState<ConnectGroupEventView[]>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<ConnectGroupEventView | 'new'>();
  const load = useCallback(() => {
    api.events(conversationId, true).then((list) => { setEvents(list); setError(undefined); }).catch((cause: unknown) => setError(errorText(cause, 'Không tải được lịch nhóm.')));
  }, [api, conversationId]);
  useEffect(() => load(), [load]);
  const replace = (next: ConnectGroupEventView) => setEvents((current) => current?.map((e) => (e.id === next.id ? next : e)));
  return (
    <>
      <W3Sheet side={side} label={`Lịch nhóm ${groupTitle}`} title={<><Calendar size={16} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> {groupTitle}</>} onClose={onClose}>
        {!events && !error ? <p className={w3.mut}>Đang tải…</p> : null}
        {events && events.length === 0 ? <p className={w3.mut}>Chưa có sự kiện sắp tới.</p> : null}
        {(events ?? []).map((event) => (
          <div key={event.id} style={{ display: 'grid', gap: 4 }}>
            <GroupEventCardView
              event={event}
              onRsvp={(r) => void api.rsvp(conversationId, event.id, r).then(replace).catch((cause: unknown) => setError(errorText(cause, 'Không lưu được.')))}
              onContribute={(v) => void api.contribute(conversationId, event.id, v).then(replace).catch((cause: unknown) => setError(errorText(cause, 'Không lưu được.')))}
            />
            {event.canEdit ? (
              <span className={w3.inline}>
                <button type="button" className={w3.textBtn} onClick={() => setEditing(event)}>Sửa</button>
                <button type="button" className={`${w3.textBtn} ${w3.textDanger}`} onClick={() => void api.cancelEvent(conversationId, event.id).then(load).catch((cause: unknown) => setError(errorText(cause, 'Không huỷ được.')))}>Huỷ sự kiện</button>
              </span>
            ) : null}
          </div>
        ))}
        {error ? <p className={w3.err} role="alert">{error}</p> : null}
        {canCreate ? <button type="button" className={w3.btn} onClick={() => setEditing('new')}>＋ Tạo sự kiện mới</button> : null}
      </W3Sheet>
      {editing ? <GroupEventForm side={side} conversationId={conversationId} initial={editing === 'new' ? undefined : editing} onSaved={() => load()} onClose={() => setEditing(undefined)} /> : null}
    </>
  );
}
