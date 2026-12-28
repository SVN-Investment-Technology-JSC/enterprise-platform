'use client';

import { Monitor, Phone, PhoneOff, Video } from 'lucide-react';
import { useEffect } from 'react';
import { UserAvatar } from '../user-avatar';
import styles from './call.module.scss';
import type { IncomingView } from './call-controller';

/** Chuông cuộc gọi đến: hai nốt luân phiên mỗi 2 giây cho tới khi nhận/từ chối/hết giờ. Không có AudioContext (thử nghiệm) thì im lặng. */
export function useRingtone(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return undefined;
    let context: AudioContext;
    try {
      context = new Ctor();
    } catch {
      return undefined;
    }
    const beep = (frequency: number, startsIn: number) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.value = 0.0001;
      oscillator.connect(gain).connect(context.destination);
      const at = context.currentTime + startsIn;
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
      oscillator.start(at);
      oscillator.stop(at + 0.35);
    };
    const ring = () => {
      void context.resume().catch(() => undefined);
      beep(784, 0);
      beep(988, 0.4);
    };
    ring();
    const timer = setInterval(ring, 2_000);
    return () => {
      clearInterval(timer);
      void context.close().catch(() => undefined);
    };
  }, [active]);
}

/**
 * Nhạc chờ cho NGƯỜI GỌI (như Zalo): "tút... tút" (hai âm 425 Hz và 475 Hz, 1 giây có tiếng rồi 3 giây im) trong lúc chờ người kia bắt máy; tắt khi có
 * người nhận, từ chối hay hết giờ. Không có AudioContext (thử nghiệm) thì im lặng.
 */
export function useRingback(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return undefined;
    let context: AudioContext;
    try {
      context = new Ctor();
    } catch {
      return undefined;
    }
    const tone = () => {
      void context.resume().catch(() => undefined);
      const at = context.currentTime;
      for (const frequency of [425, 475]) {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = frequency;
        gain.gain.value = 0.0001;
        oscillator.connect(gain).connect(context.destination);
        gain.gain.exponentialRampToValueAtTime(0.07, at + 0.05);
        gain.gain.setValueAtTime(0.07, at + 0.9);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.0);
        oscillator.start(at);
        oscillator.stop(at + 1.05);
      }
    };
    tone();
    const timer = setInterval(tone, 4_000);
    return () => {
      clearInterval(timer);
      void context.close().catch(() => undefined);
    };
  }, [active]);
}

/** Hộp thoại cuộc gọi đến: ai gọi, thoại hay video, nhóm bao nhiêu người; Nhận / Từ chối / Xem trước thiết bị rồi nhận. */
export function IncomingCallDialog({
  incoming,
  nameOf,
  onAccept,
  onPreview,
  onDecline,
}: {
  readonly incoming: IncomingView;
  readonly nameOf: (userId: string) => string;
  readonly onAccept: () => void;
  readonly onPreview: () => void;
  readonly onDecline: () => void;
}) {
  useRingtone(true);
  const { call } = incoming;
  const caller = nameOf(call.initiatorId);
  // Khách ERP Connect gọi: nhiều nhân viên cùng đổ chuông nhưng đây là cuộc 1-1 với khách.
  const others = call.connect ? 0 : call.participants.length - 2;
  const kind = call.media === 'video' ? 'video' : 'thoại';
  return (
    <div className={styles.incoming} role="alertdialog" aria-label={`Cuộc gọi ${kind} đến từ ${caller}`} aria-live="assertive">
      <div className={styles.incomingHead}>
        <span className={styles.ringAvatar}>
          <UserAvatar userId={call.initiatorId} name={caller} size={52} />
        </span>
        <span className={styles.incomingText}>
          <strong>{caller}</strong>
          <span>
            {call.connect ? 'Khách hàng · ' : ''}Cuộc gọi {kind}
            {others > 0 ? ` nhóm (và ${others} người khác)` : ''}
          </span>
        </span>
      </div>
      <div className={styles.incomingActions}>
        <button type="button" className={`${styles.btn} ${styles.btnDanger}`} onClick={onDecline}>
          <PhoneOff aria-hidden="true" /> Từ chối
        </button>
        {/* Không tự lấy focus: đang gõ (Enter/Space) không được vô tình nhận máy. */}
        <button type="button" className={`${styles.btn} ${styles.btnOk}`} onClick={onAccept}>
          {call.media === 'video' ? <Video aria-hidden="true" /> : <Phone aria-hidden="true" />} Nhận
        </button>
      </div>
      <button type="button" className={styles.linkButton} onClick={onPreview}>
        Xem trước micro/camera rồi nhận
      </button>
    </div>
  );
}

/**
 * Cuộc gọi đến đang đổ chuông ở Trợ lý máy tính của chính mình (máy chủ báo `ringOn: 'desktop'`): trang web KHÔNG kêu, không bật hộp, chỉ
 * hiện dải nhỏ này; người dùng muốn nhận trên web thì bấm "Nhận ở đây".
 */
export function IncomingOnAssistantBar({
  incoming,
  nameOf,
  onAcceptHere,
}: {
  readonly incoming: IncomingView;
  readonly nameOf: (userId: string) => string;
  readonly onAcceptHere: () => void;
}) {
  const caller = nameOf(incoming.call.initiatorId);
  return (
    <div className={styles.returnBar} role="status" aria-label="Cuộc gọi đến đang hiện ở Trợ lý máy tính">
      <Monitor aria-hidden="true" />
      <span>
        {caller} đang gọi · đang hiện ở Trợ lý máy tính
      </span>
      <button type="button" className={`${styles.btn} ${styles.btnOk}`} onClick={onAcceptHere}>
        Nhận ở đây
      </button>
    </div>
  );
}
