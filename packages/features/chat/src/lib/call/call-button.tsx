'use client';

import type { ChatConversationView } from '@enterprise-platform/contracts-chat';
import { Phone, Video } from 'lucide-react';
import styles from './call.module.scss';
import { useCall } from './call-context';

/**
 * Nút gọi thoại / gọi video ở đầu hội thoại 1-1 và nhóm. Không hiện ở cuộc chung toàn công ty (không có người cụ thể để gọi), khi trang không
 * có cuộc gọi (chưa cấu hình LiveKit) hoặc khi đang trong một cuộc gọi khác. Bấm chỉ mở màn xem trước thiết bị, chưa gọi ai.
 */
export function CallButtons({ conversation, title }: { readonly conversation: ChatConversationView; readonly title: string }) {
  const call = useCall();
  if (!call?.snapshot.enabled || conversation.kind === 'company') return null;
  const launcher = call.launcher;
  const busy = call.snapshot.phase !== 'idle' || call.snapshot.incoming !== null || Boolean(launcher?.activeWindow);
  const limit = call.snapshot.maxParticipants;
  const tooMany = conversation.memberCount > limit;
  // Trang phân hệ web: cuộc gọi mở trong cửa sổ riêng (chuyển phân hệ không rớt); trợ lý máy tính: ngay trong khung chat.
  const start = (media: 'audio' | 'video') =>
    launcher ? launcher.requestWindow({ kind: 'start', conversationId: conversation.id, media, title }) : call.controller.beginStart(conversation.id, media, title);
  const reason = busy ? 'Bạn đang trong một cuộc gọi' : tooMany ? `Nhóm quá đông để gọi (tối đa ${limit} người)` : null;
  return (
    <>
      <button
        type="button"
        className={styles.headButton}
        aria-label="Gọi thoại"
        title={reason ?? 'Gọi thoại'}
        disabled={busy || tooMany}
        onClick={() => start('audio')}
      >
        <Phone aria-hidden="true" />
      </button>
      <button
        type="button"
        className={styles.headButton}
        aria-label="Gọi video"
        title={reason ?? 'Gọi video'}
        disabled={busy || tooMany}
        onClick={() => start('video')}
      >
        <Video aria-hidden="true" />
      </button>
    </>
  );
}

/**
 * Bắt đầu một cuộc gọi tới một cuộc trò chuyện từ nơi khác ngoài đầu hội thoại (nút "Gọi lại" trong lịch sử cuộc gọi): cùng luồng với {@link CallButtons}
 * (mở cửa sổ cuộc gọi riêng ở trang phân hệ, màn xem trước ngay trong khung ở trợ lý). `null` khi trang không có cuộc gọi hoặc tính năng chưa bật.
 */
export function useCallStarter(): { readonly busy: boolean; readonly start: (conversationId: string, media: 'audio' | 'video', title: string) => void } | null {
  const call = useCall();
  if (!call?.snapshot.enabled) return null;
  const launcher = call.launcher;
  const busy = call.snapshot.phase !== 'idle' || call.snapshot.incoming !== null || Boolean(launcher?.activeWindow);
  return {
    busy,
    start: (conversationId, media, title) =>
      launcher ? launcher.requestWindow({ kind: 'start', conversationId, media, title }) : call.controller.beginStart(conversationId, media, title),
  };
}

/**
 * Vào một cuộc họp bằng link (`/meet/<mã>`) từ chat: trang phân hệ web mở trang họp trong cửa sổ riêng (chuyển phân hệ không rớt cuộc họp);
 * trợ lý máy tính (WebView2, không có popup) vào ngay trong khung chat, cùng cách với cuộc gọi, nên không cần sửa app Rust. `null` khi trang
 * không có tính năng gọi/họp.
 */
export function useMeetingOpener(): { readonly busy: boolean; readonly open: (code: string) => void } | null {
  const call = useCall();
  if (!call?.snapshot.enabled) return null;
  const launcher = call.launcher;
  const busy = call.snapshot.phase !== 'idle' || call.snapshot.incoming !== null;
  return {
    busy,
    open: (code) => (launcher ? launcher.requestWindow({ kind: 'meeting', code }) : void call.controller.beginMeeting(code)),
  };
}
