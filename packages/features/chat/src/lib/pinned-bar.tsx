'use client';

import { ChevronDown, ChevronUp, Pin, PinOff } from 'lucide-react';
import { useState } from 'react';
import type { NameOf } from './chat-model';
import styles from './chat.module.scss';

/** Một tin đang ghim ở đầu cuộc trò chuyện. */
export interface PinnedItem {
  readonly id: string;
  readonly senderId: string;
  readonly body: string;
  readonly hasAttachments: boolean;
  readonly pinnedBy: string;
}

function excerpt(item: PinnedItem): string {
  const flat = item.body.replace(/\s+/g, ' ').trim();
  return flat || (item.hasAttachments ? 'Tệp đính kèm' : '');
}

/**
 * Thanh tin ghim ở đầu khung chat (chat nội bộ và trao đổi công việc dùng chung): tin ghim mới nhất; có nhiều tin thì mở rộng
 * để xem hết. Bấm một tin để nhảy tới nó; nút "Bỏ ghim" ai cũng dùng được (như Zalo).
 */
export function PinnedBar({
  pins,
  nameOf,
  onJump,
  onUnpin,
}: {
  /** Mới ghim trước. */
  pins: readonly PinnedItem[];
  nameOf: NameOf;
  onJump: (messageId: string) => void;
  /** Vắng thì không có nút bỏ ghim (người chỉ xem). */
  onUnpin?: (messageId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (pins.length === 0) return null;
  const shown = expanded ? pins : pins.slice(0, 1);
  return (
    <section className={styles.pinnedBar} aria-label={`Tin nhắn đã ghim (${pins.length})`}>
      <ul className={styles.pinnedList}>
        {shown.map((pin) => (
          <li key={pin.id} className={styles.pinnedItem}>
            <Pin aria-hidden="true" className={styles.pinnedIcon} />
            <button type="button" className={styles.pinnedText} title={`${nameOf(pin.senderId)}: ${excerpt(pin)}`} onClick={() => onJump(pin.id)}>
              <strong>{nameOf(pin.senderId)}</strong>
              <span>{excerpt(pin)}</span>
            </button>
            {onUnpin ? (
              <button type="button" className={styles.iconButton} aria-label="Bỏ ghim" title="Bỏ ghim" onClick={() => onUnpin(pin.id)}>
                <PinOff aria-hidden="true" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {pins.length > 1 ? (
        <button
          type="button"
          className={styles.pinnedToggle}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          {expanded ? 'Thu gọn' : `Xem cả ${pins.length} tin ghim`}
        </button>
      ) : null}
    </section>
  );
}
