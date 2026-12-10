'use client';

import { clockTime } from '../chat-model';
import styles from '../emoji-sticker.module.scss';
import { LottieSticker } from './lottie-sticker';

/** Nội dung tin nhãn dán: nhãn dán lớn không khung, tự phát vài lần khi vào khung nhìn rồi dừng (bấm để phát lại), kèm giờ gửi. */
export function StickerMessage({ stickerId, mine, createdAt }: { stickerId: string; mine: boolean; createdAt: string }) {
  return (
    <div className={mine ? `${styles.stickerMessage} ${styles.stickerMessageMine}` : styles.stickerMessage} role="img" aria-label="Nhãn dán">
      <LottieSticker id={stickerId} className={styles.stickerFrame} mode="loops" />
      {createdAt ? <span className={styles.stickerTime}>{clockTime(createdAt)}</span> : null}
    </div>
  );
}
