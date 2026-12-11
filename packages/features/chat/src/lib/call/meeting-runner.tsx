'use client';

import { Loader2, VideoOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useCall } from './call-context';
import { useCallWindowAlive } from './call-window-app';
import styles from './call.module.scss';
import { meetingPath } from './meeting-link';

/** Đường tới trang đăng nhập, nhớ trang họp để đăng nhập xong quay lại đúng link. */
export const meetingLoginUrl = (code: string): string => `/login?next=${encodeURIComponent(meetingPath(code))}`;

/** Chuyển trang (tách ra để thử nghiệm thay được). */
export const navigation = { replace: (url: string): void => window.location.replace(url) };

export function MeetCard({ title, children, actions }: { readonly title: string; readonly children?: ReactNode; readonly actions?: ReactNode }) {
  return (
    <div className={styles.windowPage}>
      <div className={styles.endedCard} style={{ color: '#0f172a' }} role="alert">
        <strong>{title}</strong>
        {children}
        {actions}
      </div>
    </div>
  );
}

export const Waiting = ({ text }: { readonly text: string }) => (
  <div className={styles.windowPage} role="status">
    <Loader2 aria-hidden="true" /> {text}
  </div>
);

type RunState =
  | { readonly kind: 'starting' }
  /** Đã ở màn xem trước / trong họp (CallLayer vẽ). */
  | { readonly kind: 'active' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly message: string };

/** Mở cuộc họp khi tính năng sẵn sàng; báo "còn sống" cho các tab ERP; hiện lối vào lại khi chưa ở trong họp. */
export function MeetingRunner({
  code,
  guest,
}: {
  readonly code: string;
  /** Trang của KHÁCH: không có lối "Về ERP"/đăng nhập; có "Đổi tên". `onBegin` gọi mỗi lần bắt đầu vào (bỏ cờ huỷ chờ). */
  readonly guest?: { readonly onRename: () => void; readonly onBegin?: () => void };
}) {
  const call = useCall();
  const snapshot = call?.snapshot;
  const controller = call?.controller;
  const started = useRef(false);
  const [state, setState] = useState<RunState>({ kind: 'starting' });
  const [waitedTooLong, setWaitedTooLong] = useState(false);

  const open = useCallback(async () => {
    if (!controller) return;
    setState({ kind: 'starting' });
    guest?.onBegin?.();
    const result = await controller.beginMeeting(code);
    if (result.ok) setState({ kind: 'active' });
    else if (result.status === 401 && !guest) navigation.replace(meetingLoginUrl(code));
    else if (result.status === 404 || result.status === 403) setState({ kind: 'missing' });
    else setState({ kind: 'failed', message: result.message });
    // Lỗi đã hiện trong thẻ nên bỏ toast trùng.
    if (!result.ok) controller.dismissError();
  }, [code, controller, guest]);

  useEffect(() => {
    if (!snapshot?.enabled || started.current) return;
    started.current = true;
    void open();
  }, [open, snapshot?.enabled]);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedTooLong(true), 8_000);
    return () => clearTimeout(timer);
  }, []);

  const phase = snapshot?.phase;
  const home = guest ? null : <a href="/">Về ERP</a>;
  const rename = guest ? (
    <button type="button" className={styles.btn} onClick={guest.onRename}>
      Đổi tên hiển thị
    </button>
  ) : null;
  const live = phase === 'preview' || phase === 'joining' || phase === 'in-call' || (state.kind === 'starting' && !started.current);
  useCallWindowAlive(live, snapshot?.call?.callId ?? null);

  if (!snapshot) return null;
  if (!snapshot.enabled) {
    return waitedTooLong ? <MeetCard title={guest ? 'Chưa kết nối được cuộc họp, vui lòng tải lại trang.' : 'Tính năng họp chưa được bật cho công ty của bạn.'} actions={home} /> : <Waiting text="Đang chuẩn bị cuộc họp..." />;
  }
  if (state.kind === 'missing') return <MeetCard title="Cuộc họp không tồn tại hoặc bạn không có quyền." actions={home ?? rename} />;
  if (state.kind === 'failed') {
    return (
      <MeetCard
        title="Không mở được cuộc họp"
        actions={
          <>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void open()}>
              Thử lại
            </button>
            {home}
            {rename}
          </>
        }
      >
        {state.message}
      </MeetCard>
    );
  }
  if (state.kind === 'active' && phase === 'idle' && !snapshot.incoming) {
    // Đã huỷ ở màn xem trước, vào không được, hoặc đã đóng thẻ "cuộc họp kết thúc": cho vào lại hoặc về ERP.
    return (
      <MeetCard
        title="Bạn chưa ở trong cuộc họp"
        actions={
          <>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void open()} autoFocus>
              Vào lại cuộc họp
            </button>
            {home}
            {rename}
          </>
        }
      >
        <span>
          <VideoOff aria-hidden="true" size={16} /> Bấm "Vào lại cuộc họp" để xem trước mic/camera rồi tham gia.
        </span>
      </MeetCard>
    );
  }
  return null;
}
