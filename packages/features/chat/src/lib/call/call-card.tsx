'use client';

import type { ChatConversationView, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { Phone, PhoneMissed, PhoneOff, Video } from 'lucide-react';
import { callCardText, type CallCard, type CallCardIcon } from '../call-card';
import { clockTime } from '../chat-model';
import styles from '../chat.module.scss';
import { useCallStarter } from './call-button';

const ICONS: Record<CallCardIcon, typeof Phone> = { video: Video, audio: Phone, missed: PhoneMissed, declined: PhoneOff };

/**
 * Thẻ cuộc gọi trong khung tin nhắn (như Zalo): tiêu đề đậm, dòng phụ có biểu tượng, đường kẻ rồi nút "GỌI LẠI". Chữ theo góc nhìn người xem
 * (xem `callCardText`). Thẻ không có menu sửa/thu hồi/trả lời/chuyển tiếp. "Gọi lại" bắt đầu cuộc gọi cùng loại tới hội thoại này qua luồng gọi sẵn có
 * (như nút gọi ở đầu hội thoại); khoá khi đang bận, ẩn khi trang không có cuộc gọi hoặc ở cuộc chung toàn công ty.
 */
export function CallCardView({
  message,
  card,
  me,
  conversation,
  title,
}: {
  readonly message: ChatMessageView;
  readonly card: CallCard;
  readonly me: string;
  readonly conversation: ChatConversationView;
  readonly title: string;
}) {
  const starter = useCallStarter();
  const text = callCardText(card, me, conversation.kind === 'group' || card.mode === 'room');
  const Icon = ICONS[text.icon];
  const mine = message.senderId.toLowerCase() === me.toLowerCase();
  const kindLabel = card.media === 'video' ? 'video' : 'thoại';
  const canCallBack = Boolean(starter) && conversation.kind !== 'company';
  const busy = Boolean(starter?.busy);
  return (
    <div className={mine ? `${styles.callCardRow} ${styles.callCardRowMine}` : styles.callCardRow}>
      <div className={text.missed ? `${styles.callCard} ${styles.callCardMissed}` : styles.callCard} role="group" aria-label={`${text.title}, ${text.subtitle}`}>
        <div className={styles.callCardHead}>
          <strong className={styles.callCardTitle}>{text.title}</strong>
          <span className={styles.callCardSub}>
            <Icon aria-hidden="true" />
            {text.subtitle}
          </span>
        </div>
        {canCallBack ? (
          <>
            <hr className={styles.callCardRule} />
            <button
              type="button"
              className={styles.callCardAction}
              disabled={busy}
              title={busy ? 'Bạn đang trong một cuộc gọi' : `Gọi ${kindLabel} lại`}
              aria-label={`Gọi lại, cuộc gọi ${kindLabel}`}
              onClick={() => starter?.start(conversation.id, card.media, title)}
            >
              Gọi lại
            </button>
          </>
        ) : null}
      </div>
      <time className={styles.callCardTime} dateTime={message.createdAt}>
        {clockTime(message.createdAt)}
      </time>
    </div>
  );
}
