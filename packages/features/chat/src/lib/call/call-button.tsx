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
  const busy = call.snapshot.phase !== 'idle' || call.snapshot.incoming !== null;
  const limit = call.snapshot.maxParticipants;
  const tooMany = conversation.memberCount > limit;
  const reason = busy ? 'Bạn đang trong một cuộc gọi' : tooMany ? `Nhóm quá đông để gọi (tối đa ${limit} người)` : null;
  return (
    <>
      <button
        type="button"
        className={styles.headButton}
        aria-label="Gọi thoại"
        title={reason ?? 'Gọi thoại'}
        disabled={busy || tooMany}
        onClick={() => call.controller.beginStart(conversation.id, 'audio', title)}
      >
        <Phone aria-hidden="true" />
      </button>
      <button
        type="button"
        className={styles.headButton}
        aria-label="Gọi video"
        title={reason ?? 'Gọi video'}
        disabled={busy || tooMany}
        onClick={() => call.controller.beginStart(conversation.id, 'video', title)}
      >
        <Video aria-hidden="true" />
      </button>
    </>
  );
}
