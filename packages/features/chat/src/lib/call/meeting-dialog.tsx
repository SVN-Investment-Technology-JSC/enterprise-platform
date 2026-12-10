'use client';

import { toast } from '@enterprise-platform/shared-ui';
import { DateTimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Copy, ExternalLink, Send, Trash2, UserPlus, Video } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { chatApi } from '../chat-api';
import { useChat } from '../chat-context';
import { copyText } from '../clipboard';
import styles from '../chat.module.scss';
import { Shell } from '../conversation-dialogs';
import { ForwardDialog } from '../forward-dialog';
import { useMeetingOpener } from './call-button';
import { meetingApi as defaultApi, type Meeting, type MeetingApi } from './meeting-api';
import { formatMeetingTime, meetingShareText } from './meeting-link';

export const MEETING_TITLE_MAX = 120;
export const MEETING_DESCRIPTION_MAX = 500;

type Tab = 'create' | 'mine';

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

/** Khối link dành cho khách: ô link + nút sao chép lời mời. */
function GuestLinkField({ meeting, id }: { readonly meeting: Meeting; readonly id: string }) {
  if (!meeting.guestUrl) return null;
  return (
    <div className={styles.field}>
      <label htmlFor={id}>Link cho khách (người ngoài công ty)</label>
      <div className={styles.meetingLink}>
        <input id={id} readOnly value={meeting.guestUrl} onFocus={(event) => event.currentTarget.select()} />
      </div>
      <span className={styles.fieldHint}>
        Khách mở link, nhập tên rồi vào họp ngay trên trình duyệt (máy tính hay điện thoại), không cần tài khoản hay cài ứng dụng. Khách chỉ vào được khi có
        người trong công ty đang ở trong phòng.
      </span>
      <div className={styles.meetingActions}>
        <button type="button" className={styles.ghost} onClick={() => void copyGuestLink(meeting)}>
          <UserPlus aria-hidden="true" size={16} /> Sao chép lời mời cho khách
        </button>
      </div>
    </div>
  );
}

/** Ô chọn "Cho khách tham gia". */
function GuestToggle({ checked, disabled, onChange, id }: { readonly checked: boolean; readonly disabled?: boolean; readonly onChange: (value: boolean) => void; readonly id: string }) {
  return (
    <label htmlFor={id} className={styles.meetingGuestToggle}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>
        <strong>Cho khách tham gia</strong>
        <small>Người ngoài công ty vào bằng link riêng, không cần tài khoản.</small>
      </span>
    </label>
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

function CreatedView({ meeting, onEnter, onAnother }: { readonly meeting: Meeting; readonly onEnter: (code: string) => void; readonly onAnother: () => void }) {
  const [sending, setSending] = useState(false);
  const when = formatMeetingTime(meeting.scheduledAt);
  return (
    <div className={styles.dialogBody}>
      <div>
        <strong>{meeting.title}</strong>
        {when ? <div className={styles.fieldHint}>Dự kiến {when}</div> : null}
      </div>
      <div className={styles.field}>
        <label htmlFor="meeting-link-url">Link cuộc họp</label>
        <div className={styles.meetingLink}>
          <input id="meeting-link-url" readOnly value={meeting.url} onFocus={(event) => event.currentTarget.select()} />
        </div>
        <span className={styles.fieldHint}>Mọi người cùng công ty đã đăng nhập mở link này là vào họp được, không cần mời trước.</span>
      </div>
      <GuestLinkField meeting={meeting} id="meeting-guest-url" />
      <div className={styles.meetingActions}>
        <button type="button" className={styles.ghost} onClick={() => void copyLink(meeting)}>
          <Copy aria-hidden="true" size={16} /> Sao chép link
        </button>
        <button type="button" className={styles.ghost} onClick={() => setSending(true)}>
          <Send aria-hidden="true" size={16} /> Gửi vào chat
        </button>
        <button type="button" className={styles.primary} onClick={() => onEnter(meeting.code)}>
          <Video aria-hidden="true" size={16} /> Vào họp ngay
        </button>
      </div>
      <button type="button" className={styles.linkButton} style={{ alignSelf: 'flex-start' }} onClick={onAnother}>
        Tạo cuộc họp khác
      </button>
      {sending ? <SendToChat meeting={meeting} onClose={() => setSending(false)} /> : null}
    </div>
  );
}

function CreateForm({ api, onCreated }: { readonly api: MeetingApi; readonly onCreated: (meeting: Meeting) => void }) {
  const [title, setTitle] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [description, setDescription] = useState('');
  const [allowGuests, setAllowGuests] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    const name = title.replace(/\s+/g, ' ').trim();
    if (!name) {
      setError('Nhập tên cuộc họp.');
      return;
    }
    const time = scheduledAt ? new Date(scheduledAt) : null;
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
      setError(cause instanceof Error && cause.message ? cause.message : 'Không tạo được cuộc họp.');
      setBusy(false);
    }
  };

  return (
    <>
      <div className={styles.dialogBody}>
        <div className={styles.field}>
          <div className={styles.fieldHeader}>
            <label htmlFor="meeting-title">Tên cuộc họp</label>
            <span className={styles.fieldHint}>
              {title.length}/{MEETING_TITLE_MAX}
            </span>
          </div>
          <input
            id="meeting-title"
            value={title}
            maxLength={MEETING_TITLE_MAX}
            autoFocus
            placeholder="Ví dụ: Họp giao ban tuần"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void submit();
            }}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="meeting-time">Giờ dự kiến (không bắt buộc)</label>
          <DateTimePickerInput id="meeting-time" aria-label="Giờ dự kiến" value={scheduledAt} onChange={setScheduledAt} height={38} />
          <span className={styles.fieldHint}>Chỉ để hiển thị, cuộc họp mở được bất cứ lúc nào.</span>
        </div>
        <div className={styles.field}>
          <label htmlFor="meeting-description">Mô tả (không bắt buộc)</label>
          <textarea
            id="meeting-description"
            value={description}
            maxLength={MEETING_DESCRIPTION_MAX}
            placeholder="Nội dung chính của cuộc họp"
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <GuestToggle id="meeting-allow-guests" checked={allowGuests} onChange={setAllowGuests} />
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className={styles.dialogFoot}>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => void submit()}>
          {busy ? 'Đang tạo…' : 'Tạo cuộc họp'}
        </button>
      </div>
    </>
  );
}

function MyMeetings({ api, onEnter }: { readonly api: MeetingApi; readonly onEnter: (code: string) => void }) {
  const { me } = useChat();
  const [items, setItems] = useState<readonly Meeting[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [sending, setSending] = useState<Meeting | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const setGuests = async (meeting: Meeting, allowGuests: boolean) => {
    if (!api.setGuests || toggling) return;
    setToggling(meeting.id);
    try {
      const updated = await api.setGuests(meeting.id, allowGuests);
      setItems((current) => (current ?? []).map((item) => (item.id === meeting.id ? updated : item)));
      toast.success(allowGuests ? 'Đã cho khách tham gia. Gửi link cho khách để mời.' : 'Đã tắt cho khách: khách không vào thêm được nữa.');
    } catch (cause) {
      toast.error(cause instanceof Error && cause.message ? cause.message : 'Không đổi được tuỳ chọn cho khách.');
    } finally {
      setToggling(null);
    }
  };

  const load = useCallback(() => {
    setError(null);
    api.mine().then(setItems, (cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được danh sách cuộc họp.'));
  }, [api]);
  useEffect(load, [load]);

  const revoke = async (meeting: Meeting) => {
    try {
      await api.remove(meeting.id);
      setItems((current) => (current ?? []).filter((item) => item.id !== meeting.id));
      setConfirming(null);
      toast.success('Đã thu hồi link họp.');
    } catch (cause) {
      toast.error(cause instanceof Error && cause.message ? cause.message : 'Không thu hồi được link họp.');
    }
  };

  if (error) {
    return (
      <div className={styles.dialogBody}>
        <p className={styles.formError} role="alert">
          {error}
        </p>
        <button type="button" className={styles.ghost} onClick={load}>
          Thử lại
        </button>
      </div>
    );
  }
  if (!items) return <div className={styles.dialogBody}>Đang tải…</div>;
  if (items.length === 0) return <div className={styles.dialogBody}>Bạn chưa có cuộc họp nào. Chọn "Tạo cuộc họp" để tạo link mời mọi người.</div>;
  return (
    <div className={styles.dialogBody}>
      <ul className={styles.meetingList} aria-label="Cuộc họp của tôi">
        {items.map((meeting) => {
          const mineOwn = meeting.createdBy.toLowerCase() === me.userId.toLowerCase();
          const when = formatMeetingTime(meeting.scheduledAt) || formatMeetingTime(meeting.createdAt);
          return (
            <li key={meeting.id} className={styles.meetingRow}>
              <strong>{meeting.title}</strong>
              <small>
                {meeting.scheduledAt ? 'Dự kiến ' : 'Tạo '}
                {when}
              </small>
              <small>{meeting.url}</small>
              {mineOwn && api.setGuests ? (
                <GuestToggle
                  id={`meeting-guests-${meeting.id}`}
                  checked={meeting.allowGuests === true}
                  disabled={toggling === meeting.id}
                  onChange={(value) => void setGuests(meeting, value)}
                />
              ) : null}
              {mineOwn ? <GuestLinkField meeting={meeting} id={`meeting-guest-url-${meeting.id}`} /> : null}
              <div className={styles.meetingActions}>
                <button type="button" className={styles.ghost} onClick={() => void copyLink(meeting)}>
                  <Copy aria-hidden="true" size={16} /> Sao chép
                </button>
                <button type="button" className={styles.ghost} onClick={() => setSending(meeting)}>
                  <Send aria-hidden="true" size={16} /> Gửi vào chat
                </button>
                <button type="button" className={styles.primary} onClick={() => onEnter(meeting.code)}>
                  <ExternalLink aria-hidden="true" size={16} /> Vào họp
                </button>
                {mineOwn ? (
                  confirming === meeting.id ? (
                    <>
                      <button type="button" className={styles.ghost} onClick={() => void revoke(meeting)}>
                        Xác nhận thu hồi
                      </button>
                      <button type="button" className={styles.ghost} onClick={() => setConfirming(null)}>
                        Không
                      </button>
                    </>
                  ) : (
                    <button type="button" className={styles.ghost} onClick={() => setConfirming(meeting.id)} title="Thu hồi link: không ai vào được bằng link này nữa">
                      <Trash2 aria-hidden="true" size={16} /> Thu hồi
                    </button>
                  )
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {sending ? <SendToChat meeting={sending} onClose={() => setSending(null)} /> : null}
    </div>
  );
}

/**
 * Hộp "Họp bằng link": tạo cuộc họp (tên bắt buộc, giờ dự kiến và mô tả tuỳ chọn) rồi hiện link với Sao chép / Gửi vào chat / Vào họp ngay;
 * thẻ "Cuộc họp của tôi" liệt kê các cuộc đã tạo (Sao chép, Vào họp, Thu hồi do người tạo). `api` để thử nghiệm bằng dữ liệu giả.
 */
export function MeetingDialog({ onClose, api = defaultApi, initialTab = 'create' }: { readonly onClose: () => void; readonly api?: MeetingApi; readonly initialTab?: Tab }) {
  const opener = useMeetingOpener();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [created, setCreated] = useState<Meeting | null>(null);

  const enter = (code: string) => {
    if (!opener) return;
    if (opener.busy) {
      toast.error('Bạn đang trong một cuộc gọi khác.');
      return;
    }
    opener.open(code);
    onClose();
  };

  return (
    <Shell labelId="chat-meeting" title="Họp bằng link" description="Tạo link để mọi người trong công ty (và khách nếu bạn cho phép) vào họp, như Zoom hoặc Meet." onClose={onClose}>
      <div className={styles.meetingTabs} role="tablist" aria-label="Họp bằng link">
        <button type="button" role="tab" aria-selected={tab === 'create'} className={tab === 'create' ? `${styles.tab} ${styles.tabActive}` : styles.tab} onClick={() => setTab('create')}>
          Tạo cuộc họp
        </button>
        <button type="button" role="tab" aria-selected={tab === 'mine'} className={tab === 'mine' ? `${styles.tab} ${styles.tabActive}` : styles.tab} onClick={() => setTab('mine')}>
          Cuộc họp của tôi
        </button>
      </div>
      {tab === 'create' ? (
        created ? (
          <CreatedView meeting={created} onEnter={enter} onAnother={() => setCreated(null)} />
        ) : (
          <CreateForm api={api} onCreated={setCreated} />
        )
      ) : (
        <MyMeetings api={api} onEnter={enter} />
      )}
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
      <button type="button" className={className} style={style} aria-label="Họp" title="Họp bằng link: tạo cuộc họp, xem cuộc họp của tôi" onClick={() => setOpen(true)}>
        <Video aria-hidden="true" />
      </button>
      {open ? <MeetingDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}
