'use client';

import { DataGrid, toast, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput, TimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { MEETING_DEFAULT_DURATION_MINUTES, MEETING_PARTICIPANTS_MAX } from '@enterprise-platform/contracts-chat';
import { CircleHelp, Copy, MoreHorizontal, Send, Trash2, UserPlus, Video, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { chatApi } from '../chat-api';
import { useChat } from '../chat-context';
import { copyText } from '../clipboard';
import styles from '../chat.module.scss';
import { Shell } from '../conversation-dialogs';
import { ForwardDialog } from '../forward-dialog';
import { MemberPicker } from '../member-picker';
import { useOrganization, usePeople } from '../people-directory';
import { useMeetingOpener } from './call-button';
import { meetingApi as defaultApi, type Meeting, type MeetingApi, type MeetingParticipant } from './meeting-api';
import { formatMeetingTime, meetingShareText } from './meeting-link';

export const MEETING_TITLE_MAX = 120;
export const MEETING_DESCRIPTION_MAX = 500;

const GUEST_HINT = 'Người ngoài công ty vào bằng link riêng, không cần tài khoản.';

/** Sao chép link và báo kết quả bằng thông báo nhỏ. */
async function copyLink(meeting: Meeting): Promise<void> {
  if (await copyText(meeting.url)) toast.success('Đã sao chép link cuộc họp.');
  else toast.error('Không sao chép được, hãy chọn và chép link thủ công.');
}

/** Sao chép link KHÁCH (người ngoài, không tài khoản). */
async function copyGuestLink(meeting: Meeting): Promise<void> {
  if (!meeting.guestUrl) return;
  if (await copyText(meetingShareText(meeting.title, meeting.guestUrl, meeting.scheduledAt))) toast.success('Đã sao chép lời mời cho khách.');
  else toast.error('Không sao chép được, hãy chọn và chép link thủ công.');
}

const pad = (value: number) => String(value).padStart(2, '0');
/** Ngày hôm nay (YYYY-MM-DD) theo giờ máy. */
function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const errorText = (cause: unknown, fallback: string) => (cause instanceof Error && cause.message ? cause.message : fallback);
const guestToast = (allowGuests: boolean) =>
  toast.success(allowGuests ? 'Đã cho khách tham gia. Gửi link cho khách để mời.' : 'Đã tắt cho khách: khách không vào thêm được nữa.');

/** Ô "Cho phép khách tham gia cuộc họp" (kèm dấu "?" giải thích bằng tooltip). */
function GuestToggle({ checked, disabled, onChange, id }: { readonly checked: boolean; readonly disabled?: boolean; readonly onChange: (value: boolean) => void; readonly id: string }) {
  return (
    <div className={styles.meetingGuestToggle}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <label htmlFor={id}>Cho phép khách tham gia cuộc họp</label>
      <span className={styles.meetingHelp} title={GUEST_HINT} aria-label={GUEST_HINT} role="img">
        <CircleHelp aria-hidden="true" size={15} />
      </span>
    </div>
  );
}

/** Hộp chọn hội thoại để đăng link họp thành một tin (dùng lại hộp "Chuyển tiếp"). */
function SendToChat({ meeting, onClose }: { readonly meeting: Meeting; readonly onClose: () => void }) {
  const text = meetingShareText(meeting.title, meeting.url, meeting.scheduledAt);
  return (
    <ForwardDialog
      body={text}
      attachmentCount={0}
      attachmentsForwarded
      title="Gửi link họp vào chat"
      actionLabel="Gửi"
      busyLabel="Đang gửi…"
      doneMessage={(count) => `Đã gửi link họp vào ${count} cuộc trò chuyện.`}
      forward={async (conversationIds) => {
        for (const id of conversationIds) await chatApi.send(id, { body: text });
      }}
      onClose={onClose}
    />
  );
}

/** Chức danh · đơn vị (phòng ban) của một người theo sơ đồ tổ chức dùng chung của chat; chưa có dữ liệu thì rỗng. */
function useRoleOf(): (userId: string) => string {
  const { data } = useOrganization(true);
  const placements = useMemo(() => new Map((data?.placements ?? []).map((entry) => [entry.userId.toLowerCase(), entry])), [data]);
  const units = useMemo(() => new Map((data?.units ?? []).map((unit) => [unit.id, unit.name])), [data]);
  return useCallback(
    (userId: string) => {
      const placement = placements.get(userId.toLowerCase());
      const unit = placement?.unitId ? units.get(placement.unitId) : undefined;
      return [placement?.positionName, unit].filter((part): part is string => Boolean(part && part.trim())).join(' · ');
    },
    [placements, units],
  );
}

/** Dòng "Chức danh · Phòng ban" của người được mời do máy chủ trả. */
const participantRole = (participant: MeetingParticipant) =>
  [participant.positionName, participant.unitName].filter((part): part is string => Boolean(part && part.trim())).join(' · ');

/** Người tổ chức = chính mình (chỉ đọc). */
function OrganizerField() {
  const { me } = useChat();
  return (
    <div className={styles.meetingField}>
      <label htmlFor="meeting-organizer">Người tổ chức</label>
      <input id="meeting-organizer" className={`${styles.meetingInput} ${styles.meetingOrganizer}`} readOnly tabIndex={-1} value={me.fullName || me.email} />
    </div>
  );
}

/** Bảng chọn người tham gia: dùng lại bộ chọn thành viên của chat (theo cá nhân / theo phòng ban, chức danh). Bấm ra ngoài thì đóng. */
function ParticipantPickerDialog({ selected, onDone, onClose }: { readonly selected: readonly string[]; readonly onDone: (ids: string[]) => void; readonly onClose: () => void }) {
  const { me } = useChat();
  const { people } = usePeople();
  const [picked, setPicked] = useState<string[]>([...selected]);
  return (
    <Shell
      labelId="meeting-participants-picker"
      title="Chọn người tham gia"
      onClose={onClose}
      className={styles.dialogWide}
      foot={
        <div className={styles.dialogFoot}>
          <span className={styles.footInfo}>{picked.length > 0 ? `Đã chọn ${picked.length} người` : 'Chưa chọn ai'}</span>
          <button type="button" className={styles.ghost} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={styles.meetingPrimary} onClick={() => onDone(picked)}>
            Xong
          </button>
        </div>
      }
    >
      <div className={`${styles.dialogBody} ${styles.dialogBodyFill}`}>
        <MemberPicker people={people} me={me.userId} selected={picked} onChange={setPicked} maxSelected={MEETING_PARTICIPANTS_MAX} />
      </div>
    </Shell>
  );
}

/** Ô "Người tham gia": danh sách đã chọn (tên + chức danh/phòng ban, bỏ được từng người) và nút mở bảng chọn. */
function ParticipantsField({ value, disabled, onChange }: { readonly value: readonly string[]; readonly disabled?: boolean; readonly onChange: (ids: string[]) => void }) {
  const { byId } = usePeople();
  const roleOf = useRoleOf();
  const [picking, setPicking] = useState(false);
  return (
    <div className={styles.meetingField}>
      <div className={styles.fieldHeader}>
        <span className={styles.meetingLabel} id="meeting-participants-label">
          Người tham gia
        </span>
        <span className={styles.fieldHint}>{value.length > 0 ? `${value.length} người` : null}</span>
      </div>
      <div className={styles.meetingPeopleBox}>
        {value.length === 0 ? (
          <span className={styles.meetingPeopleEmpty}>Chưa chọn ai</span>
        ) : (
          <ul className={styles.meetingPeople} aria-labelledby="meeting-participants-label">
            {value.map((userId) => {
              const name = byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng';
              const role = roleOf(userId);
              return (
                <li key={userId}>
                  <span className={styles.meetingPersonText}>
                    <strong>{name}</strong>
                    {role ? <small>{role}</small> : null}
                  </span>
                  <button type="button" className={styles.meetingIconButton} aria-label={`Bỏ ${name}`} title={`Bỏ ${name}`} disabled={disabled} onClick={() => onChange(value.filter((id) => id !== userId))}>
                    <X aria-hidden="true" size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <button type="button" className={styles.meetingSecondary} disabled={disabled} onClick={() => setPicking(true)}>
          <UserPlus aria-hidden="true" size={15} /> {value.length > 0 ? 'Thêm/bớt' : 'Chọn người'}
        </button>
      </div>
      {picking ? (
        <ParticipantPickerDialog
          selected={value}
          onClose={() => setPicking(false)}
          onDone={(ids) => {
            onChange(ids);
            setPicking(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** "HH:mm" cộng thêm số phút, trong cùng ngày (quá nửa đêm thì dừng ở 23:55). */
function addMinutes(time: string, minutes: number): string {
  const [hours, mins] = time.split(':').map(Number) as [number, number];
  const total = Math.min(hours * 60 + mins + minutes, 23 * 60 + 55);
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/**
 * Phần thiết lập phòng SẮP tạo: người tham gia, tên + ngày + giờ bắt đầu/kết thúc (+ mô tả khi cần), khung "Đường dẫn phòng họp" (nút Tạo cuộc
 * họp) và ô cho khách. Tạo xong thì form tự xoá để tạo phòng tiếp ngay; phòng vừa tạo lên đầu "Danh sách phòng họp" (tô sáng), mọi thao tác ở menu
 * "…" của dòng đó. Người được mời nhận thông báo "mời bạn họp trực tuyến" từ máy chủ.
 */
function MeetingSetup({ api, onCreated }: { readonly api: MeetingApi; readonly onCreated: (meeting: Meeting) => void }) {
  const [title, setTitle] = useState('');
  // Ngày và giờ chọn riêng (lịch tháng + cột giờ/phút) để popup vừa cả màn hẹp; ghép lại thành thời điểm khi tạo. Giờ kết thúc cùng ngày.
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [participants, setParticipants] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [describing, setDescribing] = useState(false);
  const [allowGuests, setAllowGuests] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  /** Về form trống (giữ nguyên khi tạo lỗi để người dùng sửa). */
  const clear = () => {
    setTitle('');
    setStartDate('');
    setStartTime('');
    setEndTime('');
    setParticipants([]);
    setDescription('');
    setDescribing(false);
    setAllowGuests(false);
    setError(null);
  };

  const submit = async () => {
    if (busy) return;
    const name = title.replace(/\s+/g, ' ').trim();
    if (!name) {
      setError('Nhập tên cuộc họp.');
      return;
    }
    if (startDate && !startTime) {
      setError('Chọn giờ bắt đầu.');
      return;
    }
    const time = startDate && startTime ? new Date(`${startDate}T${startTime}:00`) : null;
    if (time && Number.isNaN(time.getTime())) {
      setError('Giờ dự kiến không hợp lệ.');
      return;
    }
    const end = time && endTime ? new Date(`${startDate}T${endTime}:00`) : null;
    if (end && (Number.isNaN(end.getTime()) || end.getTime() <= (time as Date).getTime())) {
      setError('Giờ kết thúc phải sau giờ bắt đầu.');
      return;
    }
    setBusy(true);
    setError(null);
    let meeting: Meeting;
    try {
      const note = description.trim();
      meeting = await api.create({
        title: name,
        ...(time ? { scheduledAt: time.toISOString() } : {}),
        ...(end ? { endAt: end.toISOString() } : {}),
        ...(note ? { description: note } : {}),
        ...(allowGuests ? { allowGuests: true } : {}),
        ...(participants.length > 0 ? { participantUserIds: participants } : {}),
      });
    } catch (cause) {
      setError(errorText(cause, 'Không tạo được cuộc họp.'));
      setBusy(false);
      return;
    }
    onCreated(meeting);
    clear();
    setBusy(false);
    titleRef.current?.focus();
    // Tự sao chép link để dán ngay; không sao chép được thì vẫn là tạo thành công.
    let copied = false;
    try {
      copied = await copyText(meeting.url);
    } catch {
      copied = false;
    }
    const invited = participants.length > 0 ? `, đã mời ${participants.length} người` : '';
    toast.success(copied ? `Đã tạo cuộc họp${invited} và sao chép link.` : `Đã tạo cuộc họp${invited}.`);
  };

  return (
    <>
      <ParticipantsField value={participants} disabled={busy} onChange={setParticipants} />
      <div className={styles.meetingField}>
        <div className={styles.fieldHeader}>
          <span className={styles.meetingLabel}>Tên cuộc họp và thời gian</span>
          <span className={styles.fieldHint}>
            {title.length}/{MEETING_TITLE_MAX}
          </span>
        </div>
        <div className={styles.meetingTitleRow}>
          <input
            ref={titleRef}
            id="meeting-title"
            aria-label="Tên cuộc họp"
            className={`${styles.meetingInput} ${styles.meetingTitleInput}`}
            value={title}
            maxLength={MEETING_TITLE_MAX}
            readOnly={busy}
            autoFocus
            placeholder="Ví dụ: Họp giao ban tuần"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit();
            }}
          />
          <div className={styles.meetingWhen}>
            <div className={styles.meetingDate}>
              <DatePickerInput
                id="meeting-date"
                aria-label="Ngày bắt đầu"
                placeholder="Ngày"
                value={startDate}
                onChange={(value) => {
                  setStartDate(value);
                  if (!value) {
                    setStartTime('');
                    setEndTime('');
                  }
                }}
                disabled={busy}
                height={38}
              />
            </div>
            <div className={styles.meetingClock} title="Giờ bắt đầu">
              <TimePickerInput
                aria-label="Giờ bắt đầu"
                value={startTime}
                onChange={(value) => {
                  setStartTime(value);
                  // Chọn giờ trước khi chọn ngày: lấy ngày hôm nay (như "Today" của mẫu), đổi ngày sau nếu cần.
                  if (!startDate) setStartDate(todayLocal());
                  // Chưa đặt giờ kết thúc (hoặc giờ kết thúc không còn sau giờ bắt đầu): gợi ý họp 60 phút.
                  if (!endTime || endTime <= value) setEndTime(addMinutes(value, MEETING_DEFAULT_DURATION_MINUTES));
                }}
                disabled={busy}
                height={38}
                minuteStep={5}
              />
            </div>
            <span className={styles.meetingDash} aria-hidden="true">
              –
            </span>
            <div className={styles.meetingClock} title="Giờ kết thúc">
              <TimePickerInput aria-label="Giờ kết thúc" value={endTime} onChange={setEndTime} disabled={busy || !startTime} height={38} minuteStep={5} />
            </div>
          </div>
        </div>
        {describing ? (
          <textarea
            id="meeting-description"
            aria-label="Mô tả"
            className={styles.meetingTextarea}
            value={description}
            maxLength={MEETING_DESCRIPTION_MAX}
            placeholder="Nội dung chính của cuộc họp"
            autoFocus
            onChange={(event) => setDescription(event.target.value)}
          />
        ) : (
          <button type="button" className={`${styles.linkButton} ${styles.meetingAddNote}`} onClick={() => setDescribing(true)}>
            + Thêm mô tả
          </button>
        )}
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <section className={styles.meetingBox} aria-labelledby="meeting-link-label">
        <h4 id="meeting-link-label">Đường dẫn phòng họp</h4>
        <div className={styles.meetingLinkRow}>
          <div className={styles.meetingLinkField}>
            <input id="meeting-link-url" aria-label="Link cuộc họp" readOnly value="" placeholder="Có link sau khi tạo cuộc họp" />
          </div>
          <button type="button" className={styles.meetingPrimary} disabled={busy} onClick={() => void submit()}>
            {busy ? 'Đang tạo…' : 'Tạo cuộc họp'}
          </button>
        </div>
      </section>

      <GuestToggle id="meeting-allow-guests" checked={allowGuests} disabled={busy} onChange={setAllowGuests} />
    </>
  );
}

/** Menu "…" của một dòng: nổi trên hộp (portal), bám theo nút khi cuộn, đóng khi bấm ra ngoài, đổi cỡ cửa sổ hoặc chọn xong. */
function RowMenu({
  meeting,
  own,
  canToggleGuests,
  toggling,
  onEnter,
  onSend,
  onGuests,
  onRevoke,
}: {
  readonly meeting: Meeting;
  readonly own: boolean;
  readonly canToggleGuests: boolean;
  readonly toggling: boolean;
  readonly onEnter: () => void;
  readonly onSend: () => void;
  readonly onGuests: (value: boolean) => void;
  readonly onRevoke: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // Đặt menu ngay dưới nút "…", canh phải; sát đáy cửa sổ thì lật lên trên. Cuộn hộp thì menu đi theo nút.
  const reposition = useCallback(() => {
    if (!trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const height = menu.current?.offsetHeight ?? 0;
    const below = rect.bottom + 4;
    const top = height && below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 4) : below;
    setPlace({ top, right: Math.max(8, window.innerWidth - rect.right) });
  }, []);
  useLayoutEffect(() => {
    if (open) reposition();
  }, [open, confirming, reposition]);

  useEffect(() => {
    if (!open) return undefined;
    const close = () => {
      setOpen(false);
      setConfirming(false);
    };
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) close();
    };
    const onScroll = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) reposition();
    };
    document.addEventListener('mousedown', onPointer);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open, reposition]);

  const run = (action: () => void) => () => {
    setOpen(false);
    setConfirming(false);
    action();
  };

  const view = open ? (
    <div
      ref={menu}
      role="menu"
      aria-label={`Thao tác: ${meeting.title}`}
      className={styles.meetingMenu}
      style={place ? { top: place.top, right: place.right } : { visibility: 'hidden' }}
    >
      <button type="button" role="menuitem" onClick={run(onEnter)}>
        <Video aria-hidden="true" size={15} /> Vào họp
      </button>
      <button type="button" role="menuitem" onClick={run(() => void copyLink(meeting))}>
        <Copy aria-hidden="true" size={15} /> Sao chép link
      </button>
      <button type="button" role="menuitem" onClick={run(onSend)}>
        <Send aria-hidden="true" size={15} /> Mời: gửi vào chat
      </button>
      {own && canToggleGuests ? (
        <label className={styles.meetingMenuCheck} title={GUEST_HINT}>
          <input type="checkbox" checked={meeting.allowGuests === true} disabled={toggling} onChange={(event) => onGuests(event.target.checked)} />
          Cho phép khách tham gia
        </label>
      ) : null}
      {own && meeting.guestUrl ? (
        <button type="button" role="menuitem" onClick={run(() => void copyGuestLink(meeting))}>
          <UserPlus aria-hidden="true" size={15} /> Sao chép lời mời cho khách
        </button>
      ) : null}
      {own ? (
        confirming ? (
          <div className={styles.meetingMenuConfirm}>
            <button
              type="button"
              role="menuitem"
              className={styles.danger}
              onClick={() =>
                void onRevoke().then((done) => {
                  setConfirming(false);
                  if (done) setOpen(false);
                })
              }
            >
              Xác nhận thu hồi
            </button>
            <button type="button" role="menuitem" onClick={() => setConfirming(false)}>
              Không
            </button>
          </div>
        ) : (
          <button type="button" role="menuitem" className={styles.danger} title="Thu hồi link: không ai vào được bằng link này nữa" onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden="true" size={15} /> Thu hồi
          </button>
        )
      ) : null}
    </div>
  ) : null;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.meetingIconButton}
        aria-label={`Chi tiết: ${meeting.title}`}
        title="Chi tiết"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setConfirming(false);
          setOpen((value) => !value);
        }}
      >
        <MoreHorizontal aria-hidden="true" size={16} />
      </button>
      {view && typeof document !== 'undefined' ? createPortal(view, document.body) : view}
    </>
  );
}

/** Bề ngang cửa sổ cho bảng danh sách: rộng (đủ cột), vừa (gộp cột), hẹp (điện thoại, xếp dọc). */
type ListLayout = 'wide' | 'medium' | 'narrow';
const NARROW_QUERY = '(max-width: 560px)';
const MEDIUM_QUERY = '(max-width: 900px)';
function useListLayout(): ListLayout {
  const [layout, setLayout] = useState<ListLayout>('wide');
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const narrow = window.matchMedia(NARROW_QUERY);
    const medium = window.matchMedia(MEDIUM_QUERY);
    const update = () => setLayout(narrow.matches ? 'narrow' : medium.matches ? 'medium' : 'wide');
    update();
    narrow.addEventListener('change', update);
    medium.addEventListener('change', update);
    return () => {
      narrow.removeEventListener('change', update);
      medium.removeEventListener('change', update);
    };
  }, []);
  return layout;
}

/** "09:00 20/12/2026 – 10:00" (cùng ngày) hoặc đủ hai đầu; không đặt giờ thì "Tạo <lúc tạo>". */
function meetingWhen(meeting: Meeting): string {
  const start = formatMeetingTime(meeting.scheduledAt);
  if (!start) {
    const created = formatMeetingTime(meeting.createdAt);
    return created ? `Tạo ${created}` : '';
  }
  const end = formatMeetingTime(meeting.endAt);
  if (!end) return start;
  const sameDay = start.slice(-10) === end.slice(-10);
  return `${start} – ${sameDay ? end.slice(0, 5) : end}`;
}

/**
 * Khung "Danh sách phòng họp" (phòng tôi tạo + phòng tôi được mời): Tên | Thời gian | Link của tôi | Link khách (chỉ phòng tôi tạo, đang bật khách) |
 * Người tham gia | "…" (menu thao tác). Sắp xếp, co giãn cột, chữ tự xuống dòng (DataGrid dùng chung); hiện đủ link, hiện hết danh sách.
 */
function MeetingTable({
  api,
  items,
  error,
  highlight,
  onReload,
  onEnter,
  onUpdated,
  onRemoved,
}: {
  readonly api: MeetingApi;
  readonly items: readonly Meeting[] | null;
  readonly error: string | null;
  readonly highlight: string | null;
  readonly onReload: () => void;
  readonly onEnter: (code: string) => void;
  readonly onUpdated: (meeting: Meeting) => void;
  readonly onRemoved: (meeting: Meeting) => void;
}) {
  const { me } = useChat();
  const layout = useListLayout();
  const [sending, setSending] = useState<Meeting | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const setGuests = async (meeting: Meeting, allowGuests: boolean) => {
    if (!api.setGuests || toggling) return;
    setToggling(meeting.id);
    try {
      onUpdated(await api.setGuests(meeting.id, allowGuests));
      guestToast(allowGuests);
    } catch (cause) {
      toast.error(errorText(cause, 'Không đổi được tuỳ chọn cho khách.'));
    } finally {
      setToggling(null);
    }
  };

  const revoke = async (meeting: Meeting): Promise<boolean> => {
    try {
      await api.remove(meeting.id);
      onRemoved(meeting);
      toast.success('Đã thu hồi link họp.');
      return true;
    } catch (cause) {
      toast.error(errorText(cause, 'Không thu hồi được link họp.'));
      return false;
    }
  };

  const own = (meeting: Meeting) => meeting.isOwner ?? meeting.createdBy.toLowerCase() === me.userId.toLowerCase();

  const nameCell = (meeting: Meeting, extra: ReactNode = null) => (
    <div className={styles.meetingCellName}>
      <strong>{meeting.title}</strong>
      <span className={own(meeting) ? styles.meetingRoleOwner : styles.meetingRoleInvited}>
        {own(meeting) ? 'Chủ phòng' : `Mời bởi ${meeting.createdByName ?? 'đồng nghiệp'}`}
      </span>
      {meeting.allowGuests ? <span className={styles.meetingGuestTag}>Có khách</span> : null}
      {extra}
    </div>
  );
  const timeCell = (meeting: Meeting) => <small className={styles.meetingCellTime}>{meetingWhen(meeting)}</small>;
  const linkCell = (meeting: Meeting) => <span className={styles.meetingCellLink}>{meeting.url}</span>;
  const guestCell = (meeting: Meeting) =>
    own(meeting) && meeting.guestUrl ? <span className={styles.meetingCellLink}>{meeting.guestUrl}</span> : <span className={styles.meetingCellMuted}>—</span>;
  const peopleCell = (meeting: Meeting) => {
    const list = meeting.participants ?? [];
    if (list.length === 0) return <span className={styles.meetingCellMuted}>—</span>;
    return (
      <ul className={styles.meetingCellPeople}>
        {list.map((person) => {
          const role = participantRole(person);
          return (
            <li key={person.userId}>
              <strong>{person.name}</strong>
              {role ? <small>{role}</small> : null}
            </li>
          );
        })}
      </ul>
    );
  };
  const labelled = (label: string, body: ReactNode) => (
    <div className={styles.meetingCellBlock}>
      <span>{label}</span>
      {body}
    </div>
  );

  const name: DataGridColumn<Meeting> = { key: 'title', title: 'Tên phòng họp', sortValue: (meeting) => meeting.title, render: (meeting) => nameCell(meeting) };
  const time: DataGridColumn<Meeting> = { key: 'time', title: 'Thời gian', width: 150, sortValue: (meeting) => meeting.scheduledAt ?? meeting.createdAt ?? '', render: timeCell };
  const mine: DataGridColumn<Meeting> = { key: 'url', title: 'Link của tôi', sortValue: (meeting) => meeting.url, render: linkCell };
  const guest: DataGridColumn<Meeting> = { key: 'guest', title: 'Link khách', sortValue: (meeting) => (own(meeting) ? (meeting.guestUrl ?? '') : ''), render: guestCell };
  const people: DataGridColumn<Meeting> = {
    key: 'people',
    title: 'Người tham gia',
    sortValue: (meeting) => (meeting.participants ?? []).map((person) => person.name).join(', '),
    render: peopleCell,
  };
  const actions: DataGridColumn<Meeting> = {
    key: 'actions',
    title: 'Chi tiết',
    width: 66,
    align: 'center',
    render: (meeting) => (
      <RowMenu
        meeting={meeting}
        own={own(meeting)}
        canToggleGuests={Boolean(api.setGuests)}
        toggling={toggling === meeting.id}
        onEnter={() => onEnter(meeting.code)}
        onSend={() => setSending(meeting)}
        onGuests={(value) => void setGuests(meeting, value)}
        onRevoke={() => revoke(meeting)}
      />
    ),
  };
  // Rộng: đủ 6 cột. Vừa: thời gian dưới tên, hai link chung một cột. Hẹp (điện thoại): một cột xếp dọc + "…". Mọi link hiện đủ, tự xuống dòng.
  const columns: DataGridColumn<Meeting>[] =
    layout === 'wide'
      ? [name, time, mine, guest, people, actions]
      : layout === 'medium'
        ? [
            { ...name, render: (meeting) => nameCell(meeting, timeCell(meeting)) },
            {
              ...mine,
              title: 'Link',
              render: (meeting) => (
                <div className={styles.meetingCellStack}>
                  {labelled('Của tôi', linkCell(meeting))}
                  {own(meeting) && meeting.guestUrl ? labelled('Khách', guestCell(meeting)) : null}
                </div>
              ),
            },
            people,
            actions,
          ]
        : [
            {
              ...name,
              title: 'Phòng họp',
              render: (meeting) =>
                nameCell(
                  meeting,
                  <div className={styles.meetingCellStack}>
                    {timeCell(meeting)}
                    {labelled('Link của tôi', linkCell(meeting))}
                    {own(meeting) && meeting.guestUrl ? labelled('Link khách', guestCell(meeting)) : null}
                    {(meeting.participants ?? []).length > 0 ? labelled('Người tham gia', peopleCell(meeting)) : null}
                  </div>,
                ),
            },
            actions,
          ];

  let content: ReactNode;
  if (error) {
    content = (
      <div className={styles.meetingListState}>
        <p className={styles.formError} role="alert">
          {error}
        </p>
        <button type="button" className={styles.meetingSecondary} onClick={onReload}>
          Thử lại
        </button>
      </div>
    );
  } else if (!items) {
    content = <div className={styles.meetingListState}>Đang tải…</div>;
  } else {
    content = (
      <DataGrid
        columns={columns}
        rows={items}
        rowKey={(meeting) => meeting.id}
        rowClassName={(meeting) => (meeting.id === highlight ? styles.meetingRowNew : undefined)}
        empty="Chưa có cuộc họp nào."
      />
    );
  }

  return (
    <section className={styles.meetingBox} aria-labelledby="meeting-list-label">
      <h4 id="meeting-list-label">Danh sách phòng họp</h4>
      {content}
      {sending ? <SendToChat meeting={sending} onClose={() => setSending(null)} /> : null}
    </section>
  );
}

/**
 * Hộp "Họp trực tuyến" (một màn, theo mẫu): người tổ chức, tên + thời gian bắt đầu, khung đường dẫn phòng họp (nút Tạo cuộc họp), cho khách
 * tham gia, và danh sách phòng họp của tôi. Tạo xong form tự xoá, link tự sao chép, phòng mới lên đầu danh sách (tô sáng); menu "…" của
 * mỗi dòng: Vào họp, Sao chép, Mời (gửi vào chat), khách, Thu hồi do người tạo. `api` để thử nghiệm bằng dữ liệu giả.
 */
export function MeetingDialog({ onClose, api = defaultApi }: { readonly onClose: () => void; readonly api?: MeetingApi }) {
  const opener = useMeetingOpener();
  // Phòng vừa tạo: tô sáng dòng đó trong danh sách.
  const [lastCreated, setLastCreated] = useState<string | null>(null);
  const [items, setItems] = useState<readonly Meeting[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const enter = (code: string) => {
    if (!opener) return;
    if (opener.busy) {
      toast.error('Bạn đang trong một cuộc gọi khác.');
      return;
    }
    opener.open(code);
    onClose();
  };

  const load = useCallback(() => {
    setListError(null);
    api.mine().then(setItems, (cause: unknown) => setListError(cause instanceof Error ? cause.message : 'Không tải được danh sách cuộc họp.'));
  }, [api]);
  useEffect(load, [load]);

  const replace = (meeting: Meeting) => {
    setItems((current) => (current ?? []).map((item) => (item.id === meeting.id ? meeting : item)));
  };

  return (
    <Shell labelId="chat-meeting" title="Họp trực tuyến" onClose={onClose} className={styles.meetingDialog}>
      <div className={`${styles.dialogBody} ${styles.meetingBody}`}>
        <OrganizerField />
        <MeetingSetup
          api={api}
          onCreated={(meeting) => {
            setLastCreated(meeting.id);
            setItems((current) => [meeting, ...(current ?? []).filter((item) => item.id !== meeting.id)]);
          }}
        />
        <MeetingTable
          api={api}
          items={items}
          error={listError}
          highlight={lastCreated}
          onReload={load}
          onEnter={enter}
          onUpdated={replace}
          onRemoved={(meeting) => {
            setItems((current) => (current ?? []).filter((item) => item.id !== meeting.id));
          }}
        />
      </div>
    </Shell>
  );
}

/** Nút "Họp" (tooltip) ở khung chat: mở {@link MeetingDialog}. Ẩn khi trang không có tính năng họp (chưa cấu hình LiveKit). */
export function MeetingButton({ className, style }: { readonly className?: string; readonly style?: React.CSSProperties }) {
  const opener = useMeetingOpener();
  const [open, setOpen] = useState(false);
  if (!opener) return null;
  return (
    <>
      <button type="button" className={className} style={style} aria-label="Họp" title="Họp trực tuyến: tạo cuộc họp, danh sách phòng họp" onClick={() => setOpen(true)}>
        <Video aria-hidden="true" />
      </button>
      {open ? <MeetingDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}
