'use client';

import { formatConnectMeetingTime, type ConnectMeetingConfig, type ConnectMeetingView, type CreateConnectMeetingBody } from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { CalendarDays, ChevronLeft, Plus, Video } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { copyToClipboard, customerMeetingPath, customerMeetingsApi, type CustomerMeetingsApi } from './connect-meetings-api';
import styles from './meetings.module.css';

/** Thời lượng chọn được khi lên lịch (phút). */
export const MEETING_DURATIONS = [15, 30, 45, 60, 90, 120, 180] as const;

/** Giá trị cho `<input type="datetime-local">` theo giờ máy (yyyy-MM-ddTHH:mm). */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Mốc lên lịch mặc định: nửa giờ tròn kế tiếp, cách bây giờ ít nhất 15 phút. */
export function defaultMeetingStart(now: number): number {
  const half = 30 * 60_000;
  return Math.ceil((now + 15 * 60_000) / half) * half;
}

/** Kiểm giờ họp trước khi gửi (máy chủ kiểm lại): phải ở tương lai và không xa quá `maxDays` ngày. */
export function meetingScheduleError(startMs: number, now: number, maxDays: number): string | null {
  if (!Number.isFinite(startMs)) return 'Chọn ngày giờ họp.';
  if (startMs < now - 60_000) return 'Giờ họp phải ở tương lai.';
  if (startMs > now + maxDays * 86_400_000) return `Chỉ lên lịch được trong ${maxDays} ngày tới.`;
  return null;
}

/** Cuộc họp còn hiện ở mục "Sắp diễn ra": chưa huỷ, chưa kết thúc. */
export function upcomingMeetings(items: readonly ConnectMeetingView[], now: number): ConnectMeetingView[] {
  return items
    .filter((m) => m.status !== 'cancelled' && m.status !== 'ended' && Date.parse(m.endAt) > now)
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
}

const statusTag = (meeting: ConnectMeetingView, now: number): { label: string; className: string } | null => {
  if (meeting.status === 'cancelled') return { label: 'Đã huỷ', className: styles.tagOff ?? '' };
  if (meeting.status === 'ended' || Date.parse(meeting.endAt) <= now) return { label: 'Đã kết thúc', className: styles.tagOff ?? '' };
  if (meeting.live || meeting.status === 'live' || Date.parse(meeting.scheduledAt) <= now) return { label: 'Đang diễn ra', className: styles.tagLive ?? '' };
  return null;
};

/** Thẻ một cuộc họp như mẫu: tên đậm, "Hôm nay 14:00–15:00 · 5 người tham gia", [Tham gia] [Sao chép link]. */
export function MeetingListCard({
  meeting,
  now,
  onJoin,
  onCopy,
  onCancel,
}: {
  readonly meeting: ConnectMeetingView;
  readonly now: number;
  readonly onJoin?: (meeting: ConnectMeetingView) => void;
  readonly onCopy?: (meeting: ConnectMeetingView) => void;
  readonly onCancel?: (meeting: ConnectMeetingView) => void;
}) {
  const tag = statusTag(meeting, now);
  const open = meeting.status !== 'cancelled' && meeting.status !== 'ended' && Date.parse(meeting.endAt) > now;
  return (
    <div className={styles.card} data-meeting-id={meeting.id}>
      <b className={styles.cardTitle}>
        {meeting.title}
        {tag ? <span className={`${styles.tag} ${tag.className}`}>{tag.label}</span> : null}
      </b>
      <span className={styles.muted}>
        {formatConnectMeetingTime(meeting.scheduledAt, meeting.endAt, now)} · {meeting.participantCount} người tham gia
      </span>
      {meeting.order ? <span className={styles.muted}>Đơn hàng {meeting.order.code ?? ''}</span> : null}
      {open ? (
        <span className={styles.links}>
          {onJoin ? (
            <button type="button" className={styles.link} onClick={() => onJoin(meeting)}>
              Tham gia
            </button>
          ) : null}
          {onCopy ? (
            <button type="button" className={styles.link} onClick={() => onCopy(meeting)}>
              Sao chép link
            </button>
          ) : null}
          {onCancel && meeting.canCancel ? (
            <button type="button" className={`${styles.link} ${styles.linkDanger}`} onClick={() => onCancel(meeting)}>
              Huỷ
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

interface ConversationOption {
  readonly id: string;
  readonly title: string | null;
  readonly kind: string;
}

/** Biểu mẫu "📹 Họp ngay" / "🗓 Lên lịch họp" (khách hoặc nhân viên dùng chung). */
export function MeetingForm({
  mode: initialMode,
  config,
  conversations,
  conversationId,
  defaultTitle,
  now,
  onSubmit,
  onCancel,
}: {
  readonly mode: 'now' | 'schedule';
  readonly config: Pick<ConnectMeetingConfig, 'maxScheduleDays' | 'defaultMinutes'>;
  /** Có thì cho chọn hội thoại (trang "Họp online" chung của khách). */
  readonly conversations?: readonly ConversationOption[];
  readonly conversationId?: string;
  readonly defaultTitle: string;
  readonly now: number;
  readonly onSubmit: (body: CreateConnectMeetingBody) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [title, setTitle] = useState('');
  const [start, setStart] = useState(() => toLocalInput(defaultMeetingStart(now)));
  const [minutes, setMinutes] = useState<number>(() => (MEETING_DURATIONS as readonly number[]).includes(config.defaultMinutes) ? config.defaultMinutes : 60);
  const [conversation, setConversation] = useState(conversationId ?? conversations?.[0]?.id ?? '');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const startMs = mode === 'now' ? now : new Date(start).getTime();
    const problem = mode === 'schedule' ? meetingScheduleError(startMs, now, config.maxScheduleDays) : null;
    if (problem) return setError(problem);
    if (!conversation) return setError('Chọn cuộc trò chuyện để mời họp.');
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        conversationId: conversation,
        title: (title.trim() || defaultTitle).slice(0, 120),
        scheduledAt: mode === 'now' ? null : new Date(startMs).toISOString(),
        durationMinutes: minutes,
        ...(description.trim() ? { description: description.trim().slice(0, 1000) } : {}),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa tạo được cuộc họp.');
      setBusy(false);
    }
  };
  return (
    <form
      className={styles.form}
      aria-label={mode === 'now' ? 'Họp ngay' : 'Lên lịch họp'}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className={styles.seg} role="group" aria-label="Kiểu cuộc họp">
        <button type="button" className={`${styles.segBtn} ${mode === 'now' ? styles.segOn : ''}`} aria-pressed={mode === 'now'} onClick={() => setMode('now')}>
          Họp ngay
        </button>
        <button type="button" className={`${styles.segBtn} ${mode === 'schedule' ? styles.segOn : ''}`} aria-pressed={mode === 'schedule'} onClick={() => setMode('schedule')}>
          Lên lịch họp
        </button>
      </div>
      <label className={styles.field}>
        Tên cuộc họp
        <input className={styles.input} value={title} maxLength={120} placeholder={defaultTitle} onChange={(e) => setTitle(e.target.value)} />
      </label>
      {conversations && !conversationId ? (
        <label className={styles.field}>
          Họp với
          <SearchableSelect
            searchInDropdown
            clearable={false}
            options={conversations.map((c) => ({ value: c.id, label: c.title ?? (c.kind === 'group' ? 'Nhóm' : 'Doanh nghiệp') }))}
            value={conversation}
            onChange={(v) => setConversation(v)}
          />
        </label>
      ) : null}
      <div className={styles.row}>
        {mode === 'schedule' ? (
          <label className={styles.field}>
            Bắt đầu
            <input className={styles.input} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
        ) : null}
        <label className={styles.field}>
          Thời lượng
          <SearchableSelect
            searchInDropdown
            hideDropdownSearch
            clearable={false}
            options={MEETING_DURATIONS.map((m) => ({ value: String(m), label: m < 60 ? `${m} phút` : m % 60 === 0 ? `${m / 60} giờ` : `${Math.floor(m / 60)} giờ ${m % 60} phút` }))}
            value={String(minutes)}
            onChange={(v) => setMinutes(Number(v))}
          />
        </label>
      </div>
      <label className={styles.field}>
        Nội dung (không bắt buộc)
        <textarea className={styles.input} rows={2} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.row}>
        <button type="button" className={`${styles.btn} ${styles.btnOutline}`} onClick={onCancel} disabled={busy}>
          Huỷ
        </button>
        <button type="submit" className={styles.btn} disabled={busy}>
          {busy ? 'Đang tạo…' : mode === 'now' ? 'Bắt đầu họp' : 'Lên lịch'}
        </button>
      </div>
    </form>
  );
}

/**
 * Trang "Họp online" của KHÁCH (mẫu màn 14): đầu xanh "‹ Họp online ＋ Tạo", nút "📹 Họp ngay" và "🗓 Lên lịch họp" (khi công ty cho khách tự tạo), mục "Sắp diễn ra"
 * với thẻ từng cuộc họp ([Tham gia] [Sao chép link]) và mục "Đã diễn ra". `conversationId`: chỉ cuộc họp của hội thoại đó (mở từ đầu khung chat).
 */
export function CustomerMeetingsPage({
  tenantCode,
  conversationId,
  api = customerMeetingsApi,
  onBack,
  onOpenRoom,
  now: clock = Date.now,
}: {
  readonly tenantCode?: string;
  readonly conversationId?: string;
  readonly api?: CustomerMeetingsApi;
  readonly onBack?: () => void;
  /** Mở phòng họp; vắng thì chuyển trang tới `/<mã-dn>/hop/<id>`. */
  readonly onOpenRoom?: (meeting: ConnectMeetingView) => void;
  readonly now?: () => number;
}) {
  const [config, setConfig] = useState<ConnectMeetingConfig>();
  const [items, setItems] = useState<readonly ConnectMeetingView[]>();
  const [conversations, setConversations] = useState<readonly ConversationOption[]>();
  const [form, setForm] = useState<'now' | 'schedule' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const now = clock();
  const load = useCallback(async () => {
    try {
      setItems((await api.list(conversationId)).items);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được danh sách cuộc họp.');
    }
  }, [api, conversationId]);
  useEffect(() => {
    void api.config().then(setConfig);
    void load();
  }, [api, load]);
  useEffect(() => {
    if (conversationId || !form || conversations) return;
    void api.conversations().then(setConversations).catch(() => setConversations([]));
  }, [api, conversationId, conversations, form]);
  const open = useCallback(
    (meeting: ConnectMeetingView) => {
      if (onOpenRoom) return onOpenRoom(meeting);
      if (typeof window !== 'undefined') window.location.assign(customerMeetingPath(meeting.id, tenantCode));
    },
    [onOpenRoom, tenantCode],
  );
  const copy = async (meeting: ConnectMeetingView) => {
    setNotice((await copyToClipboard(meeting.copyLink)) ? 'Đã sao chép link cuộc họp.' : meeting.copyLink);
  };
  const cancel = async (meeting: ConnectMeetingView) => {
    try {
      await api.cancel(meeting.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Chưa huỷ được cuộc họp.');
    }
  };
  const create = async (body: CreateConnectMeetingBody) => {
    const meeting = await api.create(body);
    setForm(null);
    await load();
    if (!body.scheduledAt) open(meeting);
    else setNotice('Đã lên lịch họp và gửi lời mời vào cuộc trò chuyện.');
  };
  const upcoming = useMemo(() => upcomingMeetings(items ?? [], now), [items, now]);
  const past = useMemo(() => (items ?? []).filter((m) => !upcoming.includes(m)).slice(0, 20), [items, upcoming]);
  const canCreate = Boolean(config?.enabled && config.customerCanCreate);
  return (
    <div className={styles.page}>
      <div className={styles.top}>
        <button type="button" className={styles.topBtn} onClick={onBack} disabled={!onBack} aria-label="Quay lại">
          <ChevronLeft size={18} aria-hidden="true" /> Họp online
        </button>
        {canCreate ? (
          <button type="button" className={styles.topBtn} onClick={() => setForm('schedule')}>
            <Plus size={16} aria-hidden="true" /> Tạo
          </button>
        ) : null}
      </div>
      <div className={styles.body}>
        {canCreate && !form ? (
          <>
            <button type="button" className={styles.btn} onClick={() => setForm('now')}>
              <Video aria-hidden="true" /> Họp ngay
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnOutline}`} onClick={() => setForm('schedule')}>
              <CalendarDays aria-hidden="true" /> Lên lịch họp
            </button>
          </>
        ) : null}
        {form && config ? (
          <MeetingForm
            mode={form}
            config={config}
            conversationId={conversationId}
            conversations={conversations}
            defaultTitle="Trao đổi với doanh nghiệp"
            now={now}
            onSubmit={create}
            onCancel={() => setForm(null)}
          />
        ) : null}
        {notice ? (
          <p className={styles.note} role="status">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <b className={styles.section}>Sắp diễn ra</b>
        {items === undefined && !error ? <span className={styles.empty}>Đang tải…</span> : null}
        {items && upcoming.length === 0 ? <span className={styles.empty}>Chưa có cuộc họp nào sắp diễn ra.</span> : null}
        {upcoming.map((meeting) => (
          <MeetingListCard key={meeting.id} meeting={meeting} now={now} onJoin={open} onCopy={(m) => void copy(m)} onCancel={(m) => void cancel(m)} />
        ))}
        {past.length > 0 ? (
          <>
            <b className={styles.section}>Đã diễn ra</b>
            {past.map((meeting) => (
              <MeetingListCard key={meeting.id} meeting={meeting} now={now} />
            ))}
          </>
        ) : null}
        <p className={styles.note}>Ghi hình, chia sẻ màn hình, biên bản họp tự gắn vào kênh/đơn hàng.</p>
      </div>
    </div>
  );
}
