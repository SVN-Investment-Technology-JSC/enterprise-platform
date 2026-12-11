'use client';

import {
  BrowserNotificationClient,
  NotificationProvider,
  type NotificationClient,
  type NotificationSocketHandlers,
} from '@enterprise-platform/shared-ui';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CallProvider } from './call-context';
import { CallLayer } from './call-layer';
import styles from './call.module.scss';
import { createGuestMeetingApi, MeetingApiError, meetingGuestApi, type Meeting, type MeetingGuestSession } from './meeting-api';
import { meetingPath } from './meeting-link';
import { MeetingRunner } from './meeting-runner';

/** Tên khách dùng lần trước (chỉ trên trình duyệt này) để lần sau khỏi gõ lại. */
export const GUEST_NAME_KEY = 'ep_meet_guest_name';
export const GUEST_NAME_MAX = 60;

function readName(): string {
  try {
    return window.localStorage.getItem(GUEST_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveName(name: string): void {
  try {
    window.localStorage.setItem(GUEST_NAME_KEY, name);
  } catch {
    // Trình duyệt chặn bộ nhớ: lần sau gõ lại.
  }
}

const cleanName = (value: string) => value.replace(/\s+/g, ' ').trim();

/**
 * Kết nối realtime của KHÁCH: chỉ mở socket (cookie khách) để nhận trạng thái phòng họp và gửi lệnh họp. Khách không có hộp thông báo nên các đường
 * thông báo trả rỗng thay vì gọi máy chủ (máy chủ cũng từ chối).
 */
export class GuestNotificationClient implements NotificationClient {
  private readonly socket = new BrowserNotificationClient();

  async list() {
    return { items: [] };
  }
  async groups() {
    return [];
  }
  async summary() {
    return { unreadCount: 0, lastSequence: 0 };
  }
  async sync() {
    return { resetRequired: false, events: [], summary: { unreadCount: 0, lastSequence: 0 } };
  }
  async setRead(): Promise<never> {
    throw new Error('Khách không có thông báo.');
  }
  async readAll() {
    return { unreadCount: 0, lastSequence: 0 };
  }
  async preferences() {
    return [];
  }
  async setPreferences() {
    return [];
  }
  connect(handlers: NotificationSocketHandlers) {
    return this.socket.connect(handlers);
  }
}

function Card({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className={styles.windowPage}>
      <div className={styles.endedCard} style={{ color: '#0f172a' }}>
        {children}
      </div>
    </div>
  );
}

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing'; readonly message: string }
  | { readonly kind: 'form'; readonly title: string; readonly session: MeetingGuestSession | null }
  | { readonly kind: 'in'; readonly title: string; readonly session: MeetingGuestSession };

/**
 * Trang họp của KHÁCH (`/meet/<mã>?org=<id công ty>`, người ngoài không có tài khoản): nhập tên hiển thị rồi vào họp NGAY TRÊN TRÌNH DUYỆT (máy tính
 * hay điện thoại, không cần app hay trợ lý). Vào lại / đổi tên giữ nguyên mã khách. Phòng chưa có người trong công ty thì chờ, tự vào khi người tổ
 * chức mở phòng. Giao diện họp là giao diện chung (`CallLayer`) nhưng khách không làm chủ phòng, không mời ai, không ghi âm.
 */
export function MeetingGuestApp({ code, org }: { readonly code: string; readonly org: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Cuộc họp · SVN ERP';
    let active = true;
    void Promise.all([meetingGuestApi.preview(org, code), meetingGuestApi.session()])
      .then(([meeting, session]) => {
        if (!active) return;
        const mine = session && session.code === meeting.code && session.org.toLowerCase() === org.toLowerCase() ? session : null;
        setName(mine?.name ?? readName());
        setPhase({ kind: 'form', title: meeting.title, session: mine });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const message = cause instanceof MeetingApiError && cause.status !== 404 ? cause.message : 'Cuộc họp không tồn tại, đã đóng hoặc không cho khách tham gia.';
        setPhase({ kind: 'missing', message });
      });
    return () => {
      active = false;
    };
  }, [code, org]);

  const submit = useCallback(
    async (event?: FormEvent) => {
      event?.preventDefault();
      if (busy || phase.kind !== 'form') return;
      const clean = cleanName(name);
      if (!clean) {
        setError('Vui lòng nhập tên để mọi người nhận ra bạn.');
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const joined = await meetingGuestApi.join(org, code, clean);
        saveName(clean);
        setPhase({ kind: 'in', title: joined.title, session: joined.session });
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : 'Không vào được cuộc họp.');
      } finally {
        setBusy(false);
      }
    },
    [busy, code, name, org, phase.kind],
  );

  if (phase.kind === 'loading') {
    return (
      <div className={styles.windowPage} role="status">
        <Loader2 aria-hidden="true" /> Đang mở cuộc họp...
      </div>
    );
  }
  if (phase.kind === 'missing') {
    return (
      <Card>
        <strong role="alert">Không vào được cuộc họp</strong>
        <p className={styles.guestHint}>{phase.message}</p>
        <a className={styles.guestLink} href={`/login?next=${encodeURIComponent(meetingPath(code))}`}>
          Bạn là nhân viên công ty? Đăng nhập
        </a>
      </Card>
    );
  }
  if (phase.kind === 'form') {
    return (
      <Card>
        <span className={styles.guestHint}>Bạn được mời tham gia cuộc họp</span>
        <strong className={styles.guestTitle}>{phase.title}</strong>
        <form className={styles.guestForm} onSubmit={(event) => void submit(event)} noValidate>
          <label htmlFor="meeting-guest-name">Tên hiển thị của bạn</label>
          <input
            id="meeting-guest-name"
            value={name}
            maxLength={GUEST_NAME_MAX}
            autoComplete="name"
            autoFocus
            placeholder="Ví dụ: Nguyễn Văn A - Công ty ABC"
            onChange={(event) => setName(event.target.value)}
          />
          <p className={styles.guestHint}>Mọi người trong cuộc họp thấy tên này kèm nhãn "Khách". Không cần tài khoản hay cài ứng dụng.</p>
          {error ? (
            <p className={styles.guestHint} style={{ color: '#b91c1c' }} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.guestActions}>
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy}>
              {busy ? 'Đang vào...' : phase.session ? 'Vào lại cuộc họp' : 'Tham gia cuộc họp'}
            </button>
          </div>
        </form>
        <a className={styles.guestLink} href={`/login?next=${encodeURIComponent(meetingPath(code))}`}>
          Bạn là nhân viên công ty? Đăng nhập
        </a>
      </Card>
    );
  }
  return (
    <GuestRoom
      title={phase.title}
      code={code}
      session={phase.session}
      onRename={() => setPhase({ kind: 'form', title: phase.title, session: phase.session })}
    />
  );
}

/** Phần trong phòng của khách: kết nối realtime bằng cookie khách, giao diện họp chung, màn chờ khi phòng chưa mở. */
function GuestRoom({
  title,
  code,
  session,
  onRename,
}: {
  readonly title: string;
  readonly code: string;
  readonly session: MeetingGuestSession;
  readonly onRename: () => void;
}) {
  const [waiting, setWaiting] = useState(false);
  const cancelled = useRef(false);
  const client = useMemo(() => new GuestNotificationClient(), []);
  const meeting: Meeting = useMemo(() => ({ id: '', code, url: '', title, createdBy: '' }), [code, title]);
  const api = useMemo(
    () => createGuestMeetingApi(meeting, { onWaiting: setWaiting, cancelled: () => cancelled.current }),
    [meeting],
  );
  // Thử vào lại (sau khi huỷ chờ) thì bỏ cờ huỷ.
  const onBegin = useCallback(() => {
    cancelled.current = false;
  }, []);

  return (
    <NotificationProvider client={client} toasts={false}>
      <CallProvider me={session.guestId} mode="window" meetingApi={api} guest>
        <GuestRunner code={code} onRename={onRename} onBegin={onBegin} />
        <CallLayer />
        {waiting ? (
          <div className={styles.guestWaiting} role="status" aria-live="polite">
            <div className={styles.endedCard} style={{ color: '#0f172a' }}>
              <Loader2 aria-hidden="true" />
              <strong>Đang chờ người tổ chức mở phòng họp</strong>
              <p className={styles.guestHint}>Bạn sẽ được vào ngay khi có người trong công ty vào phòng. Giữ trang này mở.</p>
              <button
                type="button"
                className={styles.btn}
                onClick={() => {
                  cancelled.current = true;
                }}
              >
                Huỷ
              </button>
            </div>
          </div>
        ) : null}
      </CallProvider>
    </NotificationProvider>
  );
}

/** Mở cuộc họp cho khách (dùng chung `MeetingRunner` của trang họp, không có lối "Về ERP"). */
function GuestRunner({ code, onRename, onBegin }: { readonly code: string; readonly onRename: () => void; readonly onBegin: () => void }) {
  const guest = useMemo(() => ({ onRename, onBegin }), [onRename, onBegin]);
  return <MeetingRunner code={code} guest={guest} />;
}
