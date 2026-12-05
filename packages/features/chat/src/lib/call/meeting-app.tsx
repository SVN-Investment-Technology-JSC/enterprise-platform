'use client';

import type { MyProfile } from '@enterprise-platform/contracts-chat';
import { NotificationProvider, SessionKeepAlive } from '@enterprise-platform/shared-ui';
import { Loader2, VideoOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChatApiError, chatApi } from '../chat-api';
import { CallProvider, useCall } from './call-context';
import { CallLayer } from './call-layer';
import { useCallWindowAlive } from './call-window-app';
import styles from './call.module.scss';
import { meetingPath, normalizeMeetingCode } from './meeting-link';

type Phase = { kind: 'loading' } | { kind: 'ready'; me: MyProfile } | { kind: 'error'; message: string } | { kind: 'login' };

/** Đường tới trang đăng nhập, nhớ trang họp để đăng nhập xong quay lại đúng link. */
export const meetingLoginUrl = (code: string): string => `/login?next=${encodeURIComponent(meetingPath(code))}`;

/** Chuyển trang (tách ra để thử nghiệm thay được). */
export const navigation = { replace: (url: string): void => window.location.replace(url) };

function MeetCard({ title, children, actions }: { readonly title: string; readonly children?: ReactNode; readonly actions?: ReactNode }) {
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

const Waiting = ({ text }: { readonly text: string }) => (
  <div className={styles.windowPage} role="status">
    <Loader2 aria-hidden="true" /> {text}
  </div>
);

/**
 * Trang họp bằng link `/meet/<mã>`: một trang ĐỘC LẬP như cửa sổ cuộc gọi riêng (`call-window-app.tsx`): có kết nối realtime riêng, màn xem trước
 * mic/camera và toàn bộ giao diện họp chạy ở đây nên chuyển phân hệ ở tab khác không rớt cuộc họp. Chưa đăng nhập thì chuyển tới đăng nhập
 * kèm `next=` để quay lại đúng link. Cuộc họp không có / người xem khác công ty thì báo chung một câu (máy chủ không lộ gì thêm).
 */
export function MeetingApp({ code: rawCode }: { readonly code: string }) {
  const code = normalizeMeetingCode(rawCode);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  useEffect(() => {
    document.title = 'Cuộc họp · SVN ERP';
    if (!code) return undefined;
    let active = true;
    chatApi
      .profile()
      .then((me) => {
        if (!active) return;
        if (!me?.userId) throw new ChatApiError('Tài khoản này không dùng được tính năng họp.', 403);
        setPhase({ kind: 'ready', me });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        if (cause instanceof ChatApiError && cause.status === 401) {
          setPhase({ kind: 'login' });
          navigation.replace(meetingLoginUrl(code));
        } else setPhase({ kind: 'error', message: cause instanceof Error ? cause.message : 'Không mở được cuộc họp.' });
      });
    return () => {
      active = false;
    };
  }, [code]);

  if (!code) return <MeetCard title="Cuộc họp không tồn tại hoặc bạn không có quyền." />;
  if (phase.kind === 'loading') return <Waiting text="Đang chuẩn bị cuộc họp..." />;
  if (phase.kind === 'login') {
    return (
      <MeetCard title="Cần đăng nhập để vào cuộc họp">
        <a href={meetingLoginUrl(code)}>Đăng nhập</a>
      </MeetCard>
    );
  }
  if (phase.kind === 'error') {
    return (
      <MeetCard title="Không mở được cuộc họp" actions={<a href="/">Về ERP</a>}>
        {phase.message}
      </MeetCard>
    );
  }
  return (
    <NotificationProvider toasts={false}>
      <SessionKeepAlive />
      <CallProvider me={phase.me.userId} mode="window">
        <MeetingRunner code={code} />
        <CallLayer />
      </CallProvider>
    </NotificationProvider>
  );
}

type RunState =
  | { readonly kind: 'starting' }
  /** Đã ở màn xem trước / trong họp (CallLayer vẽ). */
  | { readonly kind: 'active' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly message: string };

/** Mở cuộc họp khi tính năng sẵn sàng; báo "còn sống" cho các tab ERP; hiện lối vào lại khi chưa ở trong họp. */
export function MeetingRunner({ code }: { readonly code: string }) {
  const call = useCall();
  const snapshot = call?.snapshot;
  const controller = call?.controller;
  const started = useRef(false);
  const [state, setState] = useState<RunState>({ kind: 'starting' });
  const [waitedTooLong, setWaitedTooLong] = useState(false);

  const open = useCallback(async () => {
    if (!controller) return;
    setState({ kind: 'starting' });
    const result = await controller.beginMeeting(code);
    if (result.ok) setState({ kind: 'active' });
    else if (result.status === 401) navigation.replace(meetingLoginUrl(code));
    else if (result.status === 404 || result.status === 403) setState({ kind: 'missing' });
    else setState({ kind: 'failed', message: result.message });
    // Lỗi đã hiện trong thẻ nên bỏ toast trùng.
    if (!result.ok) controller.dismissError();
  }, [code, controller]);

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
  const live = phase === 'preview' || phase === 'joining' || phase === 'in-call' || (state.kind === 'starting' && !started.current);
  useCallWindowAlive(live, snapshot?.call?.callId ?? null);

  if (!snapshot) return null;
  if (!snapshot.enabled) {
    return waitedTooLong ? <MeetCard title="Tính năng họp chưa được bật cho công ty của bạn." actions={<a href="/">Về ERP</a>} /> : <Waiting text="Đang chuẩn bị cuộc họp..." />;
  }
  if (state.kind === 'missing') return <MeetCard title="Cuộc họp không tồn tại hoặc bạn không có quyền." actions={<a href="/">Về ERP</a>} />;
  if (state.kind === 'failed') {
    return (
      <MeetCard
        title="Không mở được cuộc họp"
        actions={
          <>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void open()}>
              Thử lại
            </button>
            <a href="/">Về ERP</a>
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
            <a href="/">Về ERP</a>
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
