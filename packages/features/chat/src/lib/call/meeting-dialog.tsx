'use client';

import { DataGrid, toast, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput, TimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { CircleHelp, Copy, Info, MoreHorizontal, Share2, Trash2, UserPlus, Video } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useChat } from '../chat-context';
import { copyText } from '../clipboard';
import styles from '../chat.module.scss';
import { Shell } from '../conversation-dialogs';
import { useMeetingOpener } from './call-button';
import { ParticipantsField, useRoleOf } from './meeting-participant-picker';
import { meetingApi as defaultApi, type Meeting, type MeetingApi, type MeetingParticipant } from './meeting-api';
import { formatMeetingTime, meetingShareText } from './meeting-link';
import { MeetingShareDialog } from './meeting-share-dialog';

/** Khoá nhớ kích thước hộp "Họp trực tuyến" sau khi kéo đổi cỡ. */
export const MEETING_DIALOG_SIZE_KEY = 'erp.chat.meeting-dialog.size';

export const MEETING_TITLE_MAX = 120;
export const MEETING_DESCRIPTION_MAX = 500;

const GUEST_HINT = 'Người ngoài công ty vào bằng link riêng, không cần tài khoản.';

/** Sao chép link và báo kết quả bằng thông báo nhỏ. */
async function copyLink(meeting: Meeting): Promise<void> {
  if (await copyText(meeting.url)) toast.success('Đã sao chép link cuộc họp.');
  else toast.error('Không sao chép được, hãy chọn và chép link thủ công.');
}

/** Sao chép đúng link khách (nút nhỏ cạnh link khách trong bảng/chi tiết). */
async function copyGuestUrl(meeting: Meeting): Promise<void> {
  if (!meeting.guestUrl) return;
  if (await copyText(meeting.guestUrl)) toast.success('Đã sao chép link khách.');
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

/** Dòng "Chức danh · Phòng ban" của người được mời do máy chủ trả. */
const participantRole = (participant: MeetingParticipant) =>
  [participant.positionName, participant.unitName].filter((part): part is string => Boolean(part && part.trim())).join(' · ');

/** Người tổ chức (chính mình) và ngay dưới là chức danh/phòng ban CỦA NGƯỜI TỔ CHỨC (sơ đồ tổ chức dùng chung của chat); chưa có dữ liệu thì ẩn ô này. */
function OrganizerFields() {
  const { me } = useChat();
  const roleOf = useRoleOf();
  const role = roleOf(me.userId);
  return (
    <>
      <div className={styles.meetingField}>
        <label htmlFor="meeting-organizer">Người tổ chức</label>
        <input id="meeting-organizer" className={`${styles.meetingInput} ${styles.meetingOrganizer}`} readOnly tabIndex={-1} value={me.fullName || me.email} />
      </div>
      {role ? (
        <div className={styles.meetingField}>
          <label htmlFor="meeting-role">Chức danh/Phòng ban</label>
          <input id="meeting-role" className={`${styles.meetingInput} ${styles.meetingOrganizer}`} readOnly tabIndex={-1} value={role} title={role} />
        </div>
      ) : null}
    </>
  );
}

/**
 * Phần thiết lập phòng SẮP tạo (theo mẫu): tên + ngày + giờ BẮT ĐẦU (+ mô tả khi cần), khung "Đường dẫn phòng họp" (nút Tạo cuộc họp; hàng
 * "N thành viên" + nút "Mời" chọn người tham gia hàng loạt) và ô cho khách. Không có giờ kết thúc. Tạo xong thì form tự xoá để tạo phòng tiếp
 * ngay; phòng vừa tạo lên đầu "Danh sách phòng họp" (tô sáng), thông báo có nút "Chia sẻ". Người được mời nhận thông báo "mời bạn họp trực tuyến".
 */
function MeetingSetup({ api, onCreated, onShare }: { readonly api: MeetingApi; readonly onCreated: (meeting: Meeting) => void; readonly onShare: (meeting: Meeting) => void }) {
  const [title, setTitle] = useState('');
  // Ngày và giờ chọn riêng (lịch tháng + cột giờ/phút) để popup vừa cả màn hẹp; ghép lại thành thời điểm bắt đầu khi tạo.
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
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
    setBusy(true);
    setError(null);
    let meeting: Meeting;
    try {
      const note = description.trim();
      meeting = await api.create({
        title: name,
        ...(time ? { scheduledAt: time.toISOString() } : {}),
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
    // Đường tắt gọn: nút "Chia sẻ" ngay trên thông báo (không thêm nút nào vào form).
    toast.success(copied ? `Đã tạo cuộc họp${invited} và sao chép link.` : `Đã tạo cuộc họp${invited}.`, {
      action: { label: 'Chia sẻ', onClick: () => onShare(meeting) },
    });
  };

  return (
    <>
      <div className={styles.meetingField}>
        <div className={styles.fieldHeader}>
          <span className={styles.meetingLabel}>Tên cuộc họp và thời gian bắt đầu</span>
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
                  if (!value) setStartTime('');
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
                }}
                disabled={busy}
                height={38}
                minuteStep={5}
              />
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
        <ParticipantsField value={participants} disabled={busy} onChange={setParticipants} />
      </section>

      <GuestToggle id="meeting-allow-guests" checked={allowGuests} disabled={busy} onChange={setAllowGuests} />
    </>
  );
}

/** Menu "…" (cột Chi tiết) của một dòng: nổi trên hộp (portal), bám theo nút khi cuộn, đóng khi bấm ra ngoài, đổi cỡ cửa sổ hoặc chọn xong. */
function RowMenu({
  meeting,
  own,
  canToggleGuests,
  toggling,
  onDetails,
  onEnter,
  onShare,
  onGuests,
  onRevoke,
}: {
  readonly meeting: Meeting;
  readonly own: boolean;
  readonly canToggleGuests: boolean;
  readonly toggling: boolean;
  readonly onDetails: () => void;
  readonly onEnter: () => void;
  readonly onShare: () => void;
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
      <button type="button" role="menuitem" onClick={run(onDetails)}>
        <Info aria-hidden="true" size={15} /> Xem chi tiết
      </button>
      <button type="button" role="menuitem" onClick={run(onEnter)}>
        <Video aria-hidden="true" size={15} /> Vào họp
      </button>
      <button type="button" role="menuitem" onClick={run(() => void copyLink(meeting))}>
        <Copy aria-hidden="true" size={15} /> Sao chép link
      </button>
      <button type="button" role="menuitem" onClick={run(onShare)}>
        <Share2 aria-hidden="true" size={15} /> Chia sẻ vào chat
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

/** Màn hẹp (điện thoại): bảng một cột xếp dọc + "…". */
const NARROW_QUERY = '(max-width: 560px)';
function useNarrowList(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return narrow;
}

const isOwn = (meeting: Meeting, myId: string) => meeting.isOwner ?? meeting.createdBy.toLowerCase() === myId.toLowerCase();
const memberCount = (meeting: Meeting) => (meeting.participants ?? []).length;
const membersText = (meeting: Meeting) => (memberCount(meeting) > 0 ? `${memberCount(meeting)} thành viên` : 'Chưa mời ai');

/** Một link trong bảng/chi tiết: nhãn nhỏ, link đầy đủ (tự xuống dòng) và nút sao chép nhỏ. */
function LinkLine({ label, url, onCopy }: { readonly label: string; readonly url: string; readonly onCopy: () => void }) {
  return (
    <div className={styles.meetingLinkLine}>
      <span className={styles.meetingLinkLabel}>{label}</span>
      <span className={styles.meetingLinkText}>
        <span className={styles.meetingCellLink}>{url}</span>
        <button type="button" className={styles.meetingCopyMini} aria-label={`Sao chép ${label.toLowerCase()}`} title={`Sao chép ${label.toLowerCase()}`} onClick={onCopy}>
          <Copy aria-hidden="true" size={13} />
        </button>
      </span>
    </div>
  );
}

function MeetingLinks({ meeting, own }: { readonly meeting: Meeting; readonly own: boolean }) {
  return (
    <div className={styles.meetingCellStack}>
      <LinkLine label="Link của tôi" url={meeting.url} onCopy={() => void copyLink(meeting)} />
      {own && meeting.guestUrl ? <LinkLine label="Link khách" url={meeting.guestUrl} onCopy={() => void copyGuestUrl(meeting)} /> : null}
    </div>
  );
}

/** Hộp "Xem chi tiết": giờ bắt đầu, hai link (link khách chỉ chủ phòng), đủ danh sách người tham gia kèm chức danh · phòng ban. */
function MeetingDetailsDialog({ meeting, own, onEnter, onClose }: { readonly meeting: Meeting; readonly own: boolean; readonly onEnter: () => void; readonly onClose: () => void }) {
  const start = formatMeetingTime(meeting.scheduledAt);
  const people = meeting.participants ?? [];
  return (
    <Shell
      labelId="meeting-details"
      title={meeting.title}
      description={own ? 'Bạn là chủ phòng' : `Mời bởi ${meeting.createdByName ?? 'đồng nghiệp'}`}
      onClose={onClose}
      className={styles.meetingDetailsDialog}
      foot={
        <div className={styles.dialogFoot}>
          <button type="button" className={styles.ghost} onClick={onClose}>
            Đóng
          </button>
          <button type="button" className={styles.meetingPrimary} onClick={onEnter}>
            <Video aria-hidden="true" size={15} /> Vào họp
          </button>
        </div>
      }
    >
      <div className={`${styles.dialogBody} ${styles.meetingDetailsBody}`}>
        <dl className={styles.meetingDetailsList}>
          <dt>Giờ bắt đầu</dt>
          <dd>{start || 'Chưa đặt giờ'}</dd>
          {meeting.description ? (
            <>
              <dt>Mô tả</dt>
              <dd>{meeting.description}</dd>
            </>
          ) : null}
        </dl>
        <MeetingLinks meeting={meeting} own={own} />
        <section aria-labelledby="meeting-details-people">
          <h4 id="meeting-details-people" className={styles.meetingDetailsHeading}>
            Người tham gia ({people.length})
          </h4>
          {people.length === 0 ? (
            <p className={styles.meetingCellMuted}>Chưa mời ai.</p>
          ) : (
            <ul className={styles.meetingDetailsPeople}>
              {people.map((person) => {
                const role = participantRole(person);
                return (
                  <li key={person.userId}>
                    <strong>{person.name}</strong>
                    {role ? <small>{role}</small> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Shell>
  );
}

/**
 * Khung "Danh sách phòng họp" (phòng tôi tạo + phòng tôi được mời), đúng mẫu ba cột: Tên phòng họp (tên đậm; dưới là giờ bắt đầu, "N thành
 * viên", nhãn Chủ phòng/Mời bởi…, Có khách) | Link (Link của tôi và, phòng của tôi đang bật khách, Link khách; đủ link, tự xuống dòng, nút sao
 * chép nhỏ) | Chi tiết ("…": Xem chi tiết, Vào họp, Sao chép link, Chia sẻ vào chat, khách, Thu hồi). Sắp xếp, co giãn cột (DataGrid dùng
 * chung); hiện hết danh sách. Màn hẹp: một cột xếp dọc + "…".
 */
function MeetingTable({
  api,
  items,
  error,
  highlight,
  onReload,
  onEnter,
  onShare,
  onUpdated,
  onRemoved,
}: {
  readonly api: MeetingApi;
  readonly items: readonly Meeting[] | null;
  readonly error: string | null;
  readonly highlight: string | null;
  readonly onReload: () => void;
  readonly onEnter: (code: string) => void;
  readonly onShare: (meeting: Meeting) => void;
  readonly onUpdated: (meeting: Meeting) => void;
  readonly onRemoved: (meeting: Meeting) => void;
}) {
  const { me } = useChat();
  const narrow = useNarrowList();
  const [details, setDetails] = useState<Meeting | null>(null);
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

  const own = (meeting: Meeting) => isOwn(meeting, me.userId);

  const nameCell = (meeting: Meeting, extra: ReactNode = null) => {
    const start = formatMeetingTime(meeting.scheduledAt);
    return (
      <div className={styles.meetingCellName}>
        <strong>{meeting.title}</strong>
        <span className={styles.meetingCellMeta}>
          {start ? <span>{start}</span> : null}
          <span>{membersText(meeting)}</span>
          <span className={own(meeting) ? styles.meetingRoleOwner : styles.meetingRoleInvited}>
            {own(meeting) ? 'Chủ phòng' : `Mời bởi ${meeting.createdByName ?? 'đồng nghiệp'}`}
          </span>
          {meeting.allowGuests ? <span className={styles.meetingGuestTag}>Có khách</span> : null}
        </span>
        {extra}
      </div>
    );
  };

  const name: DataGridColumn<Meeting> = {
    key: 'title',
    title: 'Tên phòng họp',
    sortValue: (meeting) => meeting.title,
    render: (meeting) => nameCell(meeting, narrow ? <MeetingLinks meeting={meeting} own={own(meeting)} /> : null),
  };
  const link: DataGridColumn<Meeting> = { key: 'url', title: 'Link', sortValue: (meeting) => meeting.url, render: (meeting) => <MeetingLinks meeting={meeting} own={own(meeting)} /> };
  const actions: DataGridColumn<Meeting> = {
    key: 'actions',
    title: 'Chi tiết',
    width: 72,
    align: 'center',
    render: (meeting) => (
      <RowMenu
        meeting={meeting}
        own={own(meeting)}
        canToggleGuests={Boolean(api.setGuests)}
        toggling={toggling === meeting.id}
        onDetails={() => setDetails(meeting)}
        onEnter={() => onEnter(meeting.code)}
        onShare={() => onShare(meeting)}
        onGuests={(value) => void setGuests(meeting, value)}
        onRevoke={() => revoke(meeting)}
      />
    ),
  };
  const columns: DataGridColumn<Meeting>[] = narrow ? [{ ...name, title: 'Phòng họp' }, actions] : [name, link, actions];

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

  // Bản mới nhất của phòng đang xem chi tiết (vd. vừa bật khách trong menu).
  const shown = details ? (items ?? []).find((item) => item.id === details.id) ?? details : null;
  return (
    <section className={styles.meetingBox} aria-labelledby="meeting-list-label">
      <h4 id="meeting-list-label">Danh sách phòng họp</h4>
      {content}
      {shown ? (
        <MeetingDetailsDialog
          meeting={shown}
          own={own(shown)}
          onEnter={() => {
            setDetails(null);
            onEnter(shown.code);
          }}
          onClose={() => setDetails(null)}
        />
      ) : null}
    </section>
  );
}

/**
 * Hộp "Họp trực tuyến" (một màn, theo mẫu): người tổ chức + chức danh/phòng ban của người tổ chức, tên + ngày giờ bắt đầu, khung đường dẫn
 * phòng họp (Tạo cuộc họp; "N thành viên" + Mời), cho khách tham gia, và danh sách phòng họp. Tạo xong form tự xoá, link tự sao chép, phòng
 * mới lên đầu danh sách (tô sáng). Hộp kéo đổi kích thước được (màn ≥ 600px, nhớ cỡ). `api` để thử nghiệm bằng dữ liệu giả.
 */
export function MeetingDialog({ onClose, api = defaultApi }: { readonly onClose: () => void; readonly api?: MeetingApi }) {
  const opener = useMeetingOpener();
  const { me } = useChat();
  // Phòng vừa tạo: tô sáng dòng đó trong danh sách.
  const [lastCreated, setLastCreated] = useState<string | null>(null);
  const [items, setItems] = useState<readonly Meeting[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [sharing, setSharing] = useState<Meeting | null>(null);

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
    <Shell labelId="chat-meeting" title="Họp trực tuyến" onClose={onClose} className={styles.meetingDialog} resizeKey={MEETING_DIALOG_SIZE_KEY}>
      <div className={`${styles.dialogBody} ${styles.meetingBody}`}>
        <OrganizerFields />
        <MeetingSetup
          api={api}
          onShare={setSharing}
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
          onShare={setSharing}
          onUpdated={replace}
          onRemoved={(meeting) => {
            setItems((current) => (current ?? []).filter((item) => item.id !== meeting.id));
          }}
        />
      </div>
      {sharing ? <MeetingShareDialog meeting={sharing} own={isOwn(sharing, me.userId)} onClose={() => setSharing(null)} /> : null}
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
