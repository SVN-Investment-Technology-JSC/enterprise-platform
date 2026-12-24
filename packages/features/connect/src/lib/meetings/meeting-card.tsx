'use client';

import { connectMeetingCardOf, formatConnectMeetingTime, type ConnectMeetingCardMeta, type ConnectMessageView } from '@enterprise-platform/contracts-connect';
import { AlarmClock, CalendarX, FileText, Video } from 'lucide-react';
import { useState } from 'react';
import { copyToClipboard, customerMeetingPath, customerMeetingsApi, staffMeetingsApi, type CustomerMeetingsApi, type StaffMeetingsApi } from './connect-meetings-api';
import styles from './meetings.module.css';

/** Tiêu đề nhỏ của thẻ theo loại (lời mời, nhắc giờ, huỷ, biên bản). */
export function meetingCardHeading(meta: ConnectMeetingCardMeta): string {
  if (meta.card === 'reminder') return 'Sắp đến giờ họp';
  if (meta.card === 'cancelled') return 'Đã huỷ cuộc họp';
  if (meta.card === 'summary') return 'Biên bản họp';
  return `Mời họp online · ${meta.createdByName}`;
}

/** "14:02–14:47 · 45 phút · 4 người: Lan, Tuấn, Chị Hoa…" của thẻ biên bản. */
export function meetingSessionLine(meta: ConnectMeetingCardMeta): string | null {
  const session = meta.session;
  if (!session) return null;
  const hm = (iso: string) => {
    const d = new Date(Date.parse(iso) + 7 * 3_600_000);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  const names = session.attendees.map((p) => p.name).filter(Boolean);
  const people = names.length > 0 ? ` · ${names.length} người: ${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}` : '';
  return `${hm(session.startedAt)}–${hm(session.endedAt)} · ${Math.max(1, session.durationMinutes)} phút${people}`;
}

const safeHttps = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
};

/**
 * Thẻ CUỘC HỌP trong khung chat Connect (tin hệ thống `systemEvent.type = 'connect.meeting'`, hai phía): lời mời / nhắc giờ ([Tham gia] [Sao chép link]), huỷ,
 * biên bản (giờ, người tham gia, biên bản, link ghi hình). Khách bấm Tham gia mở phòng họp trong cổng khách; nhân viên mở trang họp nội bộ `/meet/<mã>`.
 * Không phải thẻ cuộc họp thì trả `null` (nơi gọi vẽ dòng hệ thống như cũ).
 */
export function ConnectMeetingCard({
  message,
  side,
  tenantCode,
  onOpenRoom,
  customerApi = customerMeetingsApi,
  staffApi = staffMeetingsApi,
  now = Date.now(),
}: {
  readonly message: Pick<ConnectMessageView, 'id' | 'systemEvent' | 'body'>;
  readonly side: 'customer' | 'staff';
  readonly tenantCode?: string;
  /** Khách: mở phòng họp (vắng thì chuyển trang tới `/<mã-dn>/hop/<id>`). */
  readonly onOpenRoom?: (meetingId: string) => void;
  readonly customerApi?: Pick<CustomerMeetingsApi, 'get'>;
  readonly staffApi?: Pick<StaffMeetingsApi, 'get'>;
  readonly now?: number;
}) {
  const meta = connectMeetingCardOf(message.systemEvent);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!meta) return null;
  const ended = Date.parse(meta.endAt) <= now;
  const actionable = (meta.card === 'invited' || meta.card === 'reminder') && !ended;
  const view = () => (side === 'customer' ? customerApi.get(meta.meetingId) : staffApi.get(meta.meetingId));
  const join = async () => {
    if (side === 'customer') {
      if (onOpenRoom) return onOpenRoom(meta.meetingId);
      if (typeof window !== 'undefined') window.location.assign(customerMeetingPath(meta.meetingId, tenantCode));
      return;
    }
    // Phải mở cửa sổ NGAY trong cú bấm (trình duyệt chặn popup mở sau khi chờ mạng), rồi mới gán địa chỉ.
    const popup = typeof window !== 'undefined' ? window.open('', '_blank') : null;
    setBusy(true);
    try {
      const meeting = await view();
      if (meeting.status === 'cancelled') {
        popup?.close();
        setNotice('Cuộc họp đã bị huỷ.');
        return;
      }
      if (popup) popup.location.href = meeting.joinPath;
      else window.location.assign(meeting.joinPath);
    } catch (cause) {
      popup?.close();
      setNotice(cause instanceof Error ? cause.message : 'Không mở được cuộc họp.');
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    setBusy(true);
    try {
      const meeting = await view();
      setNotice((await copyToClipboard(meeting.copyLink)) ? 'Đã sao chép link cuộc họp.' : meeting.copyLink);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Không lấy được link cuộc họp.');
    } finally {
      setBusy(false);
    }
  };
  const Icon = meta.card === 'reminder' ? AlarmClock : meta.card === 'cancelled' ? CalendarX : meta.card === 'summary' ? FileText : Video;
  const session = meta.card === 'summary' ? meta.session : null;
  const recording = safeHttps(session?.recordingUrl);
  return (
    <div className={`${styles.chatCard} ${meta.card === 'cancelled' ? styles.chatCardCancelled : ''}`} data-message-id={message.id} data-meeting-card={meta.card}>
      <span className={styles.chatCardHead}>
        <Icon aria-hidden="true" /> {meetingCardHeading(meta)}
      </span>
      <b className={styles.cardTitle}>{meta.title}</b>
      {session ? (
        <span className={styles.muted}>{meetingSessionLine(meta)}</span>
      ) : (
        <span className={styles.muted}>
          {formatConnectMeetingTime(meta.scheduledAt, meta.endAt, now)} · {meta.participantCount} người tham gia
        </span>
      )}
      {meta.order ? <span className={styles.muted}>Đơn hàng {meta.order.code ?? ''}</span> : null}
      {session?.minutes ? <span className={styles.minutes}>{session.minutes}</span> : null}
      {recording ? (
        <a className={styles.link} href={recording} target="_blank" rel="noopener noreferrer">
          Xem bản ghi
        </a>
      ) : null}
      {actionable ? (
        <span className={styles.links}>
          <button type="button" className={styles.link} disabled={busy} onClick={() => void join()}>
            Tham gia
          </button>
          <button type="button" className={styles.link} disabled={busy} onClick={() => void copy()}>
            Sao chép link
          </button>
        </span>
      ) : null}
      {notice ? (
        <span className={styles.muted} role="status">
          {notice}
        </span>
      ) : null}
    </div>
  );
}
