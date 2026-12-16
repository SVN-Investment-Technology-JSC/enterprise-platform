'use client';

import { DataGrid, toast, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { DatePickerInput, TimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { CircleHelp, Copy, MoreHorizontal, RefreshCw, Send, Trash2, UserPlus, Video } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { chatApi } from '../chat-api';
import { useChat } from '../chat-context';
import { copyText } from '../clipboard';
import styles from '../chat.module.scss';
import { Shell } from '../conversation-dialogs';
import { ForwardDialog } from '../forward-dialog';
import { useOrganization } from '../people-directory';
import { useMeetingOpener } from './call-button';
import { meetingApi as defaultApi, type Meeting, type MeetingApi } from './meeting-api';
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
/** Ngày (YYYY-MM-DD) và giờ (HH:mm) theo giờ máy của một thời điểm ISO; sai dạng thì rỗng. */
function localParts(iso: string | undefined): { date: string; time: string } {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return { date: '', time: '' };
  return { date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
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

/** Người tổ chức (chính mình) và chức danh/phòng ban lấy từ sơ đồ tổ chức dùng chung của chat; chưa có dữ liệu thì ẩn ô chức danh. */
function OrganizerFields() {
  const { me } = useChat();
  const { data } = useOrganization(true);
  const placement = data?.placements.find((entry) => entry.userId.toLowerCase() === me.userId.toLowerCase());
  const unit = placement?.unitId ? data?.units.find((entry) => entry.id === placement.unitId)?.name : undefined;
  const role = [placement?.positionName, unit].filter((part): part is string => Boolean(part && part.trim())).join(' · ');
  return (
    <div className={styles.meetingGrid}>
      <div className={styles.meetingField}>
        <label htmlFor="meeting-organizer">Người tổ chức</label>
        <input id="meeting-organizer" className={styles.meetingInput} readOnly tabIndex={-1} value={me.fullName || me.email} />
      </div>
      {role ? (
        <div className={styles.meetingField}>
          <label htmlFor="meeting-role">Chức danh/Phòng ban</label>
          <input id="meeting-role" className={styles.meetingInput} readOnly tabIndex={-1} value={role} title={role} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Phần thiết lập: tên + thời gian bắt đầu (+ mô tả khi cần), khung "Đường dẫn phòng họp" (trước khi tạo là nút Tạo cuộc họp, tạo xong là link
 * thật với Sao chép, Mời = gửi vào chat, Vào họp ngay; biểu tượng làm mới = tạo cuộc họp khác) và ô cho khách.
 */
function MeetingSetup({
  api,
  created,
  onCreated,
  onUpdated,
  onReset,
  onEnter,
}: {
  readonly api: MeetingApi;
  readonly created: Meeting | null;
  readonly onCreated: (meeting: Meeting) => void;
  readonly onUpdated: (meeting: Meeting) => void;
  readonly onReset: () => void;
  readonly onEnter: (code: string) => void;
}) {
  const [title, setTitle] = useState('');
  // Ngày và giờ chọn riêng (lịch tháng + cột giờ/phút) để popup vừa cả màn hẹp; ghép lại thành một thời điểm khi tạo.
  const [startDate, setStartDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [description, setDescription] = useState('');
  const [describing, setDescribing] = useState(false);
  const [allowGuests, setAllowGuests] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (busy || created) return;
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
    try {
      const note = description.trim();
      const meeting = await api.create({
        title: name,
        ...(time ? { scheduledAt: time.toISOString() } : {}),
        ...(note ? { description: note } : {}),
        ...(allowGuests ? { allowGuests: true } : {}),
      });
      onCreated(meeting);
    } catch (cause) {
      setError(errorText(cause, 'Không tạo được cuộc họp.'));
    } finally {
      setBusy(false);
    }
  };

  /** Tạo cuộc họp khác: xoá form, bỏ link vừa tạo. */
  const reset = () => {
    setTitle('');
    setStartDate('');
    setStartTime('');
    setDescription('');
    setDescribing(false);
    setAllowGuests(false);
    setError(null);
    onReset();
    titleRef.current?.focus();
  };

  /** Tạo xong thì ô khách đổi thẳng cuộc họp vừa tạo (cùng thao tác bật/tắt khách của danh sách). */
  const changeGuests = async (value: boolean) => {
    if (!created) {
      setAllowGuests(value);
      return;
    }
    if (!api.setGuests || toggling) return;
    setToggling(true);
    try {
      onUpdated(await api.setGuests(created.id, value));
      guestToast(value);
    } catch (cause) {
      toast.error(errorText(cause, 'Không đổi được tuỳ chọn cho khách.'));
    } finally {
      setToggling(false);
    }
  };

  const locked = Boolean(created) || busy;
  const shown = created ? localParts(created.scheduledAt) : { date: startDate, time: startTime };
  return (
    <>
      <div className={styles.meetingField}>
        <div className={styles.fieldHeader}>
          <span className={styles.meetingLabel}>Tên cuộc họp và thời gian bắt đầu</span>
          {created ? null : (
            <span className={styles.fieldHint}>
              {title.length}/{MEETING_TITLE_MAX}
            </span>
          )}
        </div>
        <div className={styles.meetingTitleRow}>
          <input
            ref={titleRef}
            id="meeting-title"
            aria-label="Tên cuộc họp"
            className={`${styles.meetingInput} ${styles.meetingTitleInput}`}
            value={created ? created.title : title}
            maxLength={MEETING_TITLE_MAX}
            readOnly={locked}
            autoFocus
            placeholder="Ví dụ: Họp giao ban tuần"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit();
            }}
          />
          <div className={styles.meetingDate}>
            <DatePickerInput
              id="meeting-date"
              aria-label="Ngày bắt đầu"
              placeholder="Ngày bắt đầu"
              value={shown.date}
              onChange={(value) => {
                setStartDate(value);
                if (!value) setStartTime('');
              }}
              disabled={locked}
              height={38}
            />
          </div>
          <div className={styles.meetingClock} title="Giờ bắt đầu">
            <TimePickerInput
              aria-label="Giờ bắt đầu"
              value={shown.time}
              onChange={(value) => {
                setStartTime(value);
                // Chọn giờ trước khi chọn ngày: lấy ngày hôm nay (như "Today" của mẫu), đổi ngày sau nếu cần.
                if (!startDate) setStartDate(localParts(new Date().toISOString()).date);
              }}
              disabled={locked}
              height={38}
              minuteStep={5}
            />
          </div>
        </div>
        {created ? null : describing ? (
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
            <input
              id="meeting-link-url"
              aria-label="Link cuộc họp"
              readOnly
              value={created?.url ?? ''}
              placeholder="Có link sau khi tạo cuộc họp"
              onFocus={(event) => event.currentTarget.select()}
            />
            {created ? (
              <button type="button" className={styles.meetingIconButton} aria-label="Tạo cuộc họp khác" title="Tạo cuộc họp khác" onClick={reset}>
                <RefreshCw aria-hidden="true" size={16} />
              </button>
            ) : null}
          </div>
          {created ? (
            <button type="button" className={styles.meetingPrimary} aria-label="Sao chép link" onClick={() => void copyLink(created)}>
              <Copy aria-hidden="true" size={15} /> Sao chép
            </button>
          ) : (
            <button type="button" className={styles.meetingPrimary} disabled={busy} onClick={() => void submit()}>
              {busy ? 'Đang tạo…' : 'Tạo cuộc họp'}
            </button>
          )}
        </div>
        {created?.guestUrl ? (
          <div className={styles.meetingLinkRow}>
            <div className={styles.meetingLinkField}>
              <span className={styles.meetingGuestTag}>Khách</span>
              <input
                id="meeting-guest-url"
                aria-label="Link cho khách (người ngoài công ty)"
                readOnly
                value={created.guestUrl}
                onFocus={(event) => event.currentTarget.select()}
              />
            </div>
            <button type="button" className={styles.meetingSecondary} aria-label="Sao chép lời mời cho khách" title="Sao chép lời mời cho khách" onClick={() => void copyGuestLink(created)}>
              <UserPlus aria-hidden="true" size={15} /> Mời khách
            </button>
          </div>
        ) : null}
        {created ? (
          <div className={styles.meetingInviteRow}>
            <button type="button" className={styles.meetingSecondary} onClick={() => onEnter(created.code)}>
              <Video aria-hidden="true" size={16} /> Vào họp ngay
            </button>
            <button type="button" className={styles.meetingPrimary} aria-label="Mời: gửi vào chat" title="Gửi link họp vào cuộc trò chuyện" onClick={() => setSending(true)}>
              <Send aria-hidden="true" size={15} /> Mời
            </button>
          </div>
        ) : null}
      </section>

      <GuestToggle
        id="meeting-allow-guests"
        checked={created ? created.allowGuests === true : allowGuests}
        disabled={busy || toggling || (Boolean(created) && !api.setGuests)}
        onChange={(value) => void changeGuests(value)}
      />
      {sending && created ? <SendToChat meeting={created} onClose={() => setSending(false)} /> : null}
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

/** Màn hẹp (điện thoại): bảng chỉ còn Tên (kèm link) | Chi tiết. */
const NARROW_QUERY = '(max-width: 560px)';
function useNarrow(): boolean {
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

/** Khung "Danh sách phòng họp": bảng Tên | Link | Chi tiết (menu thao tác); sắp xếp, co giãn cột, chữ tự xuống dòng (DataGrid dùng chung). */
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
  const narrow = useNarrow();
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

  const columns: DataGridColumn<Meeting>[] = [
    {
      key: 'title',
      title: 'Tên phòng họp',
      sortValue: (meeting) => meeting.title,
      render: (meeting) => {
        const when = formatMeetingTime(meeting.scheduledAt) || formatMeetingTime(meeting.createdAt);
        return (
          <div className={styles.meetingCellName}>
            <strong>{meeting.title}</strong>
            {when ? (
              <small>
                {meeting.scheduledAt ? 'Dự kiến ' : 'Tạo '}
                {when}
              </small>
            ) : null}
            {narrow ? <span className={styles.meetingCellLink}>{meeting.url}</span> : null}
            {meeting.allowGuests ? <span className={styles.meetingGuestTag}>Có khách</span> : null}
          </div>
        );
      },
    },
    // Màn hẹp: link nằm dưới tên (không chia ba cột chật làm chữ vỡ từng mẩu).
    ...(narrow
      ? []
      : [
          {
            key: 'url',
            title: 'Link',
            sortValue: (meeting: Meeting) => meeting.url,
            render: (meeting: Meeting) => <span className={styles.meetingCellLink}>{meeting.url}</span>,
          },
        ]),
    {
      key: 'actions',
      title: 'Chi tiết',
      width: 66,
      align: 'center',
      render: (meeting) => (
        <RowMenu
          meeting={meeting}
          own={meeting.createdBy.toLowerCase() === me.userId.toLowerCase()}
          canToggleGuests={Boolean(api.setGuests)}
          toggling={toggling === meeting.id}
          onEnter={() => onEnter(meeting.code)}
          onSend={() => setSending(meeting)}
          onGuests={(value) => void setGuests(meeting, value)}
          onRevoke={() => revoke(meeting)}
        />
      ),
    },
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
        maxHeight={280}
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
 * Hộp "Họp trực tuyến" (một màn, theo mẫu): người tổ chức, tên + thời gian bắt đầu, khung đường dẫn phòng họp (Tạo cuộc họp → Sao chép /
 * Mời vào chat / Vào họp ngay), cho khách tham gia, và danh sách phòng họp của tôi (menu "…": Vào họp, Sao chép, Mời, khách, Thu hồi do
 * người tạo). `api` để thử nghiệm bằng dữ liệu giả.
 */
export function MeetingDialog({ onClose, api = defaultApi }: { readonly onClose: () => void; readonly api?: MeetingApi }) {
  const opener = useMeetingOpener();
  const [created, setCreated] = useState<Meeting | null>(null);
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
    setCreated((current) => (current?.id === meeting.id ? meeting : current));
  };

  return (
    <Shell labelId="chat-meeting" title="Họp trực tuyến" onClose={onClose} className={styles.meetingDialog}>
      <div className={`${styles.dialogBody} ${styles.meetingBody}`}>
        <OrganizerFields />
        <MeetingSetup
          api={api}
          created={created}
          onCreated={(meeting) => {
            setCreated(meeting);
            setItems((current) => (current ? [meeting, ...current.filter((item) => item.id !== meeting.id)] : current));
          }}
          onUpdated={replace}
          onReset={() => setCreated(null)}
          onEnter={enter}
        />
        <MeetingTable
          api={api}
          items={items}
          error={listError}
          highlight={created?.id ?? null}
          onReload={load}
          onEnter={enter}
          onUpdated={replace}
          onRemoved={(meeting) => {
            setItems((current) => (current ?? []).filter((item) => item.id !== meeting.id));
            setCreated((current) => (current?.id === meeting.id ? null : current));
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
