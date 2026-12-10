'use client';

import type { MyProfile } from '@enterprise-platform/contracts-chat';
import { NotificationProvider, SessionKeepAlive } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { ChatApiError, chatApi } from '../chat-api';
import { CallProvider } from './call-context';
import { CallLayer } from './call-layer';
import { MeetingGuestApp } from './meeting-guest-app';
import { normalizeMeetingCode } from './meeting-link';
import { MeetCard, MeetingRunner, meetingLoginUrl, navigation, Waiting } from './meeting-runner';

export { MeetingRunner, meetingLoginUrl, navigation } from './meeting-runner';

type Phase = { kind: 'loading' } | { kind: 'ready'; me: MyProfile } | { kind: 'error'; message: string } | { kind: 'login' } | { kind: 'guest' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Trang họp bằng link `/meet/<mã>`: một trang ĐỘC LẬP như cửa sổ cuộc gọi riêng (`call-window-app.tsx`): có kết nối realtime riêng, màn xem trước
 * mic/camera và toàn bộ giao diện họp chạy ở đây nên chuyển phân hệ ở tab khác không rớt cuộc họp. Chưa đăng nhập thì chuyển tới đăng nhập
 * kèm `next=` để quay lại đúng link. Cuộc họp không có / người xem khác công ty thì báo chung một câu (máy chủ không lộ gì thêm).
 */
export function MeetingApp({ code: rawCode, org: rawOrg }: { readonly code: string; readonly org?: string }) {
  const code = normalizeMeetingCode(rawCode);
  /** Link KHÁCH (`?org=<id công ty>`): chưa đăng nhập thì vào như khách thay vì bị đẩy sang trang đăng nhập. */
  const org = rawOrg && UUID.test(rawOrg) ? rawOrg : null;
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
          if (org) {
            setPhase({ kind: 'guest' });
            return;
          }
          setPhase({ kind: 'login' });
          navigation.replace(meetingLoginUrl(code));
        } else setPhase({ kind: 'error', message: cause instanceof Error ? cause.message : 'Không mở được cuộc họp.' });
      });
    return () => {
      active = false;
    };
  }, [code, org]);

  if (!code) return <MeetCard title="Cuộc họp không tồn tại hoặc bạn không có quyền." />;
  if (phase.kind === 'loading') return <Waiting text="Đang chuẩn bị cuộc họp..." />;
  if (phase.kind === 'guest') return org ? <MeetingGuestApp code={code} org={org} /> : <Waiting text="Đang chuẩn bị cuộc họp..." />;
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

