'use client';

import type { ChatLocationMeta, ChatLocationPoint } from '@enterprise-platform/contracts-chat';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useRealtimeEvent } from '@enterprise-platform/shared-ui';
import { LocationMap } from './location-map';
import { useLocationBackend } from './location-backend';
import { coordinatesText, formatDistance, formatDuration, googleMapsLink, locationStatus, simplify } from './location-model';
import styles from './location.module.scss';

export const TRAIL_WIDTH = 560;
export const TRAIL_HEIGHT = 360;

/** Bề rộng bản đồ hành trình: tối đa 560, co lại vừa màn hình hẹp. */
function useTrailWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? TRAIL_WIDTH : Math.min(TRAIL_WIDTH, window.innerWidth - 56)));
  useEffect(() => {
    const update = () => setWidth(Math.max(200, Math.min(TRAIL_WIDTH, window.innerWidth - 56)));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return width;
}

/** Hộp xem HÀNH TRÌNH của một lần chia sẻ vị trí trực tiếp: bản đồ lớn với đường đã đi, quãng đường, thời gian, vị trí hiện tại; tự cập nhật khi có điểm mới. */
export function LocationTrailDialog({
  conversationId,
  messageId,
  initial,
  onClose,
}: {
  readonly conversationId: string;
  readonly messageId: string;
  readonly initial: ChatLocationMeta;
  readonly onClose: () => void;
}) {
  const [location, setLocation] = useState<ChatLocationMeta>(initial);
  const [points, setPoints] = useState<readonly ChatLocationPoint[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const mapWidth = useTrailWidth();
  const backend = useLocationBackend();

  const load = async () => {
    try {
      const result = await backend.trail(conversationId, messageId);
      setPoints(result.points);
      setLocation(result.location);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được hành trình.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, messageId]);

  // Tin vị trí đã được khung chat tải lại với giờ cập nhật mới (chat khách: theo tín hiệu Connect): tải lại hành trình.
  const version = `${initial.updatedAt}|${initial.endedAt ?? ''}`;
  const seenVersion = useRef(version);
  useEffect(() => {
    if (version === seenVersion.current) return;
    seenVersion.current = version;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  // Có điểm mới (người gửi đang chia sẻ trực tiếp): tải lại hành trình.
  useRealtimeEvent('core.chat.changed', (event) => {
    const signal = event.data as { conversationId?: string; messageId?: string | null; change?: string };
    if (signal.conversationId === conversationId && signal.messageId === messageId && signal.change === 'location.updated') void load();
  });

  const track = simplify(points).map((point) => ({ lat: point.lat, lng: point.lng }));
  const startedAt = points[0]?.at ?? location.startedAt;
  const endAt = location.live ? now : Date.parse(location.endedAt ?? location.updatedAt);
  const seconds = Math.max(0, (endAt - Date.parse(startedAt)) / 1000);

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Hành trình" onClick={onClose}>
      <div className={styles.dialog} onClick={(event) => event.stopPropagation()}>
        <div className={styles.dialogHead}>
          <strong>Hành trình{location.label ? `: ${location.label}` : ''}</strong>
          <button type="button" className={styles.close} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <LocationMap marker={{ lat: location.lat, lng: location.lng }} track={track}
          width={mapWidth}
          height={TRAIL_HEIGHT}
          label="Hành trình đã đi"
          {...(backend.mapUrl ? { googleSrc: backend.mapUrl(conversationId, messageId, mapWidth, TRAIL_HEIGHT, `${location.updatedAt}.${points.length}`) } : {})}
        />
        {loading ? <p className={styles.muted}>Đang tải hành trình…</p> : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <dl className={styles.stats}>
          <div>
            <dt>Trạng thái</dt>
            <dd>{locationStatus(location, now)}</dd>
          </div>
          <div>
            <dt>Quãng đường</dt>
            <dd>{formatDistance(location.distanceMeters)}</dd>
          </div>
          <div>
            <dt>Thời gian</dt>
            <dd>{formatDuration(seconds)}</dd>
          </div>
          <div>
            <dt>Số điểm</dt>
            <dd>{points.length}</dd>
          </div>
        </dl>
        <p className={styles.muted}>
          Vị trí mới nhất: {coordinatesText({ lat: location.lat, lng: location.lng })} ·{' '}
          <a href={googleMapsLink({ lat: location.lat, lng: location.lng })} target="_blank" rel="noopener noreferrer">
            Mở bản đồ
          </a>
        </p>
      </div>
    </div>
  );
}
