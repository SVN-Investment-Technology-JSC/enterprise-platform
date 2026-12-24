'use client';

import type { ConnectMessageView } from '@enterprise-platform/contracts-connect';
import type { ConnectCallCardMeta } from '@enterprise-platform/contracts-realtime';
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Users, Video } from 'lucide-react';
import styles from './connect-call-card.module.css';
import { useConnectCallHandler } from '../call-slot';

/** Kết quả hiển thị của thẻ cuộc gọi theo PHÍA người xem (khách / nhân viên), như Zalo. */
export interface ConnectCallCardText {
  readonly title: string;
  readonly detail: string;
  readonly tone: 'normal' | 'missed';
  readonly direction: 'in' | 'out' | 'missed';
}

function duration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m} phút ${s % 60} giây` : `${s % 60} giây`;
}

/**
 * Chữ của thẻ cuộc gọi Connect (hợp đồng `ERP-local/connect-goi-hop-dong.md` mục 9). Phía NHÂN VIÊN coi cả doanh nghiệp là một bên (ai trong đội nghe máy cũng là "đã
 * nghe", kèm tên người nghe); phía KHÁCH không bao giờ thấy việc nhân viên nào từ chối (chỉ "Không trả lời").
 */
export function connectCallCardText(meta: ConnectCallCardMeta, side: 'customer' | 'staff'): ConnectCallCardText {
  const kind = meta.media === 'video' ? 'video' : 'thoại';
  const plain = `Cuộc gọi ${kind}`;
  const answered = Boolean(meta.answeredAt);
  const outgoing = meta.callerType === side;
  const staffSuffix = side === 'staff' && meta.staffName ? ` · ${meta.staffName}` : '';
  // Cuộc gọi NHÓM (hội thoại nhóm hoặc đã "Thêm người"): "Cuộc gọi nhóm · n người", không phân "đi/đến" theo phía.
  if (meta.group || meta.mode === 'room') {
    const joined = meta.joinedCount ?? meta.participants.filter((p) => p.status === 'joined' || p.status === 'left').length;
    if (meta.endReason === 'join_timeout') return { title: 'Không kết nối được', detail: `Cuộc gọi nhóm ${kind}`, tone: 'missed', direction: outgoing ? 'out' : 'in' };
    if (answered) return { title: `Cuộc gọi nhóm · ${Math.max(joined, 2)} người`, detail: `${plain} · ${duration(meta.durationSeconds)}`, tone: 'normal', direction: outgoing ? 'out' : 'in' };
    if (outgoing) return { title: 'Không ai trả lời', detail: `Cuộc gọi nhóm ${kind}`, tone: 'normal', direction: 'out' };
    return { title: 'Cuộc gọi nhóm nhỡ', detail: plain, tone: 'missed', direction: 'missed' };
  }
  // Đã nhận máy nhưng hai bên chưa bao giờ nghe được nhau: nói thẳng "không kết nối được" (không phải "đã gọi 0 giây"), có Gọi lại.
  if (meta.endReason === 'join_timeout') return { title: 'Không kết nối được', detail: `${plain}${staffSuffix}`, tone: 'missed', direction: outgoing ? 'out' : 'in' };
  if (answered) return { title: outgoing ? `${plain} đi` : `${plain} đến`, detail: `${duration(meta.durationSeconds)}${staffSuffix}`, tone: 'normal', direction: outgoing ? 'out' : 'in' };
  if (outgoing) {
    if (meta.endReason === 'cancelled') return { title: 'Bạn đã hủy', detail: plain, tone: 'normal', direction: 'out' };
    if (meta.endReason === 'busy') return { title: side === 'staff' ? 'Khách đang bận' : 'Đang bận', detail: plain, tone: 'normal', direction: 'out' };
    if (meta.endReason === 'declined' && side === 'staff') return { title: 'Khách đã từ chối', detail: plain, tone: 'normal', direction: 'out' };
    return { title: 'Không trả lời', detail: plain, tone: 'normal', direction: 'out' };
  }
  // Phía bị gọi, không nghe.
  if (side === 'customer' && meta.endReason === 'declined') return { title: 'Bạn đã từ chối', detail: plain, tone: 'normal', direction: 'in' };
  return { title: 'Cuộc gọi nhỡ', detail: plain, tone: 'missed', direction: 'missed' };
}

/** Thẻ cuộc gọi trong khung chat Connect (tin `kind: 'call'`), có nút GỌI LẠI khi có `onCallBack`. */
export function ConnectCallCard({
  message,
  side,
  onCallBack,
}: {
  readonly message: ConnectMessageView;
  readonly side: 'customer' | 'staff';
  readonly onCallBack?: (media: 'audio' | 'video') => void;
}) {
  const meta = message.call as ConnectCallCardMeta | null | undefined;
  // "Gọi lại" đi qua cùng chỗ cắm với nút gọi ở đầu khung chat (call-slot): có phần gọi đăng ký thì mới hiện.
  const handler = useConnectCallHandler(side);
  const callBack =
    onCallBack ?? (handler ? (media: 'audio' | 'video') => void handler({ side, conversationId: message.conversationId, mode: media === 'video' ? 'video' : 'voice', peerName: '' }) : undefined);
  if (!meta || !meta.media) return <span>{message.body}</span>;
  const text = connectCallCardText(meta, side);
  const group = Boolean(meta.group || meta.mode === 'room');
  const Icon = text.direction === 'missed' ? PhoneMissed : group ? Users : meta.media === 'video' ? Video : text.direction === 'out' ? PhoneOutgoing : text.direction === 'in' ? PhoneIncoming : Phone;
  const names = group && meta.names ? Object.values(meta.names).filter(Boolean).slice(0, 4) : [];
  return (
    <div className={styles.card}>
      <strong className={text.tone === 'missed' ? styles.missed : undefined}>{text.title}</strong>
      <span className={styles.detail}>
        <Icon size={14} aria-hidden="true" /> {text.detail}
      </span>
      {names.length > 0 ? <span className={styles.detail}>{names.join(', ')}</span> : null}
      {callBack ? (
        <button type="button" className={styles.again} onClick={() => callBack(meta.media)}>
          Gọi lại
        </button>
      ) : null}
    </div>
  );
}
