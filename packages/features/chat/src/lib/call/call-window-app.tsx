'use client';

import type { MyProfile } from '@enterprise-platform/contracts-chat';
import { NotificationProvider, SessionKeepAlive } from '@enterprise-platform/shared-ui';
import { Loader2, PhoneOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatApiError, chatApi } from '../chat-api';
import { CallProvider, useCall } from './call-context';
import { CallLayer } from './call-layer';
import {
  ALIVE_INTERVAL_MS,
  CALL_WINDOW_PATH,
  clearWindowAlive,
  createCallChannel,
  parseCallWindowRequest,
  writeWindowAlive,
  type CallWindowRequest,
} from './call-window-link';
import styles from './call.module.scss';

type Phase = { kind: 'loading' } | { kind: 'ready'; me: MyProfile } | { kind: 'error'; message: string } | { kind: 'expired' };

function Notice({ title, children }: { readonly title: string; readonly children?: React.ReactNode }) {
  return (
    <div className={styles.windowPage}>
      <div className={styles.endedCard} style={{ color: '#0f172a' }}>
        <strong>{title}</strong>
        {children}
        <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => window.close()}>
          Đóng cửa sổ
        </button>
      </div>
    </div>
  );
}

/**
 * Cửa sổ cuộc gọi riêng (`/call?start=...` hoặc `/call?accept=...`): tách khỏi trang phân hệ để chuyển phân hệ không rớt cuộc gọi. Có kết nối realtime
 * riêng; màn xem trước và toàn bộ giao diện cuộc gọi chạy ở đây. Báo cho các tab ERP biết cửa sổ còn mở (thanh "Quay lại cuộc gọi"), nghe lệnh
 * đưa lên trước. Đóng cửa sổ là rời cuộc gọi (trình duyệt hỏi xác nhận khi đang gọi; máy chủ thấy kết nối đóng thì cho người đó rời).
 */
export function CallWindowApp({ search }: { readonly search: string }) {
  const request = useMemo(() => parseCallWindowRequest(search), [search]);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  useEffect(() => {
    document.title = 'Cuộc gọi · SVN ERP';
    let active = true;
    chatApi
      .profile()
      .then((me) => {
        if (!active) return;
        if (!me?.userId) throw new ChatApiError('Tài khoản này không dùng được chat nội bộ.', 403);
        setPhase({ kind: 'ready', me });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        if (cause instanceof ChatApiError && cause.status === 401) setPhase({ kind: 'expired' });
        else setPhase({ kind: 'error', message: cause instanceof Error ? cause.message : 'Không mở được cuộc gọi.' });
      });
    return () => {
      active = false;
    };
  }, []);

  if (!request) return <Notice title="Địa chỉ cuộc gọi không hợp lệ." />;
  if (phase.kind === 'loading') {
    return (
      <div className={styles.windowPage} role="status">
        <Loader2 aria-hidden="true" /> Đang chuẩn bị cuộc gọi...
      </div>
    );
  }
  if (phase.kind === 'expired') {
    return (
      <Notice title="Phiên đăng nhập đã hết hạn">
        <a href={`/login?next=${encodeURIComponent(`${CALL_WINDOW_PATH}${search}`)}`}>Đăng nhập lại</a>
      </Notice>
    );
  }
  if (phase.kind === 'error') return <Notice title="Không mở được cuộc gọi">{phase.message}</Notice>;
  return (
    <NotificationProvider toasts={false}>
      <SessionKeepAlive />
      <CallProvider me={phase.me.userId} mode="window">
        <CallWindowRunner request={request} />
        <CallLayer />
      </CallProvider>
    </NotificationProvider>
  );
}

/**
 * Báo các tab ERP: cửa sổ cuộc gọi / họp đang mở (và ở cuộc nào); nghe lệnh "đưa lên trước". CHỈ báo khi cửa sổ thật sự đang có cuộc gọi
 * (xem trước, đang vào, đang gọi) hoặc đang khởi động. Cửa sổ chỉ còn hiện lời báo "đã kết thúc"/lỗi thì phải báo "đã đóng", nếu không các
 * tab khác cứ hiện dải "Đang trong cuộc gọi" mãi. Dùng chung cho cửa sổ cuộc gọi (`/call`) và trang họp (`/meet/<mã>`).
 */
export function useCallWindowAlive(live: boolean, callId: string | null): void {
  useEffect(() => {
    const channel = createCallChannel();
    const gone = () => {
      clearWindowAlive();
      channel.post({ type: 'gone' });
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    if (live) {
      const beat = () => {
        writeWindowAlive(callId);
        channel.post({ type: 'alive', callId });
      };
      beat();
      timer = setInterval(beat, ALIVE_INTERVAL_MS);
    } else {
      gone();
    }
    const off = channel.subscribe((message) => {
      if (message.type === 'focus') window.focus();
    });
    window.addEventListener('pagehide', gone);
    return () => {
      if (timer) clearInterval(timer);
      off();
      window.removeEventListener('pagehide', gone);
      channel.close();
    };
  }, [callId, live]);
}

/** Khởi động đúng việc của cửa sổ (gọi đi / nhận), báo "còn sống" cho các tab, tự đóng khi người dùng huỷ ở màn xem trước. */
export function CallWindowRunner({ request }: { readonly request: CallWindowRequest }) {
  const call = useCall();
  const snapshot = call?.snapshot;
  const controller = call?.controller;
  const started = useRef(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [waitedTooLong, setWaitedTooLong] = useState(false);

  // Bắt đầu khi máy chủ đã xác nhận tính năng gọi đang bật.
  useEffect(() => {
    if (!snapshot?.enabled || !controller || started.current) return;
    started.current = true;
    if (request.kind === 'start') controller.beginStart(request.conversationId, request.media, request.title || 'cuộc trò chuyện', { connect: request.connect === true });
    else if (request.kind === 'accept') void controller.beginAcceptRemote(request.callId, request.preview);
  }, [controller, request, snapshot?.enabled]);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedTooLong(true), 8_000);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (snapshot?.error) setLastError(snapshot.error);
  }, [snapshot?.error]);

  const callId = snapshot?.call?.callId ?? null;
  const phase = snapshot?.phase;
  const live = phase === 'preview' || phase === 'joining' || phase === 'in-call' || (phase === 'idle' && !started.current);
  useCallWindowAlive(live, callId);

  // Huỷ ở màn xem trước (chưa gọi ai / không nhận): đóng cửa sổ luôn. Gọi không thành (bận...) thì để lại lời báo.
  const previous = useRef(snapshot?.phase);
  useEffect(() => {
    const was = previous.current;
    previous.current = snapshot?.phase;
    if (snapshot?.phase === 'idle' && was === 'preview' && !lastError && !snapshot.error) window.close();
  }, [lastError, snapshot?.error, snapshot?.phase]);

  if (!snapshot) return null;
  if (!snapshot.enabled) {
    return waitedTooLong ? (
      <Notice title="Tính năng gọi chưa được bật cho công ty của bạn." />
    ) : (
      <div className={styles.windowPage} role="status">
        <Loader2 aria-hidden="true" /> Đang chuẩn bị cuộc gọi...
      </div>
    );
  }
  if (started.current && snapshot.phase === 'idle') {
    return (
      <Notice title="Không bắt đầu được cuộc gọi">
        <span>
          <PhoneOff aria-hidden="true" size={16} /> {lastError ?? 'Cuộc gọi đã đóng.'}
        </span>
      </Notice>
    );
  }
  return null;
}
