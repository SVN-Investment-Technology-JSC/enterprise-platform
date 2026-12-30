'use client';

import type { ChatLocationMeta, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { ExternalLink, Navigation, Route, Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LocationMap } from './location-map';
import { useLocationBackend } from './location-backend';
import { LocationTrailDialog } from './location-trail-dialog';
import { coordinatesText, directionsLink, formatDistance, googleMapsLink, locationStatus } from './location-model';
import { useIsSharing } from './live-location';
import styles from './location.module.scss';

/** Giờ hiện tại, cập nhật mỗi 30 giây để dòng "còn N phút" chạy mà không cần tải lại tin. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export const CARD_WIDTH = 260;
export const CARD_HEIGHT = 150;

/**
 * Thẻ vị trí trong bong bóng tin (như Zalo): bản đồ có ghim, mô tả, trạng thái và các nút. Vị trí tĩnh: Mở bản đồ, Chỉ đường. Chia sẻ trực tiếp: vị trí
 * mới nhất cập nhật theo tín hiệu realtime của tin, "Hành trình" xem đường đã đi và quãng đường, người gửi có nút Dừng chia sẻ.
 */
export function LocationCard({ message, mine }: { readonly message: ChatMessageView; readonly mine: boolean }) {
  const location = message.location as ChatLocationMeta;
  const now = useNow(location.live);
  const backend = useLocationBackend();
  const sharingHere = useIsSharing(message.id, backend.manager);
  const [trailOpen, setTrailOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const isLive = location.live;
  const point = { lat: location.lat, lng: location.lng };

  return (
    <div className={styles.card}>
      <LocationMap
        marker={point}
        width={CARD_WIDTH}
        height={CARD_HEIGHT}
        label={location.label ?? 'Vị trí đã chia sẻ'}
        {...(backend.mapUrl ? { googleSrc: backend.mapUrl(message.conversationId, message.id, CARD_WIDTH, CARD_HEIGHT, location.updatedAt) } : {})}
      />
      <div className={styles.cardBody}>
        <strong className={styles.cardTitle}>{location.label ?? (location.liveUntil ? 'Vị trí trực tiếp' : 'Vị trí đã chia sẻ')}</strong>
        <span className={isLive ? `${styles.status} ${styles.statusLive}` : styles.status}>{locationStatus(location, now)}</span>
        <span className={styles.muted}>
          {coordinatesText(point)}
          {location.accuracy ? ` · sai số ${location.accuracy} m` : ''}
          {location.liveUntil && location.distanceMeters > 0 ? ` · đã đi ${formatDistance(location.distanceMeters)}` : ''}
        </span>
      </div>
      <div className={styles.actions}>
        <a className={styles.action} href={googleMapsLink(point)} target="_blank" rel="noopener noreferrer">
          <ExternalLink aria-hidden="true" /> Mở bản đồ
        </a>
        {!mine ? (
          <a className={styles.action} href={directionsLink(point)} target="_blank" rel="noopener noreferrer">
            <Navigation aria-hidden="true" /> Chỉ đường
          </a>
        ) : null}
        {location.liveUntil ? (
          <button type="button" className={styles.action} onClick={() => setTrailOpen(true)}>
            <Route aria-hidden="true" /> Hành trình
          </button>
        ) : null}
        {mine && isLive ? (
          <button
            type="button"
            className={`${styles.action} ${styles.actionStop}`}
            disabled={stopping}
            onClick={async () => {
              setStopping(true);
              try {
                // Thiết bị này đang gửi thì dừng cả việc theo dõi vị trí; mở ở thiết bị khác thì chỉ báo máy chủ dừng.
                if (sharingHere) await backend.manager.stop(message.id);
                else await backend.stop(message.conversationId, message.id);
              } catch {
                // Lỗi mạng: bấm lại được; hết hạn thì máy chủ tự dừng.
              } finally {
                setStopping(false);
              }
            }}
          >
            <Square aria-hidden="true" /> Dừng chia sẻ
          </button>
        ) : null}
      </div>
      {trailOpen ? <LocationTrailDialog conversationId={message.conversationId} messageId={message.id} initial={location} onClose={() => setTrailOpen(false)} /> : null}
    </div>
  );
}
