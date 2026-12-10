'use client';

import { MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMapProvider } from './map-provider';
import { fitView, MAP_ATTRIBUTION, tilesFor, toPixel, TILE_SIZE, type LatLng } from './location-model';
import styles from './location.module.scss';

export interface MapPointOfView {
  readonly lat: number;
  readonly lng: number;
}

/**
 * Bản đồ tĩnh dựng từ ô OpenStreetMap: ghim ở `marker`, đường `track` (hành trình) nếu có. Không kéo/phóng tương tác (thẻ tin gọn và nhẹ); khung tự
 * chọn mức phóng vừa mọi điểm. Đường đi vẽ bằng SVG phủ lên ô.
 */
export function LocationMap({
  marker,
  track = [],
  width,
  height,
  zoom,
  label,
  googleSrc,
}: {
  readonly marker: LatLng;
  readonly track?: readonly LatLng[];
  readonly width: number;
  readonly height: number;
  /** Cố định mức phóng (vắng thì tự vừa các điểm). */
  readonly zoom?: number;
  readonly label?: string;
  /**
   * Địa chỉ ảnh bản đồ kiểu Google (lấy qua máy chủ ERP, khoá nằm ở máy chủ). Khi máy chủ có cấu hình Google thì dùng ảnh này; không thì (hoặc ảnh lỗi) tự vẽ
   * bằng ô OpenStreetMap như cũ.
   */
  readonly googleSrc?: string;
}) {
  const provider = useMapProvider();
  const [googleFailed, setGoogleFailed] = useState(false);
  const view = useMemo(() => {
    const fitted = fitView([marker, ...track], width, height, { single: zoom ?? 16 });
    return zoom && track.length === 0 ? { ...fitted, zoom } : fitted;
  }, [marker, track, width, height, zoom]);
  const tiles = useMemo(() => tilesFor(view), [view]);
  const pin = toPixel(marker, view);
  const path = useMemo(() => track.map((point) => toPixel(point, view)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '), [track, view]);
  const start = track.length > 1 ? toPixel(track[0]!, view) : null;

  if (googleSrc && provider === undefined) {
    // Chờ máy chủ cho biết dùng bản đồ nào (tránh nháy OpenStreetMap rồi đổi sang Google).
    return <div className={styles.map} style={{ width, height }} role="img" aria-label={label ?? 'Bản đồ vị trí'} aria-busy="true" />;
  }
  if (googleSrc && provider === 'google' && !googleFailed) {
    return (
      <div className={styles.map} style={{ width, height }} role="img" aria-label={label ?? 'Bản đồ vị trí'}>
        <img src={googleSrc} alt="" width={width} height={height} draggable={false} className={styles.googleImage} onError={() => setGoogleFailed(true)} />
      </div>
    );
  }

  return (
    <div className={styles.map} style={{ width, height }} role="img" aria-label={label ?? 'Bản đồ vị trí'}>
      {tiles.map((tile) => (
        <img
          key={tile.key}
          src={tile.url}
          alt=""
          width={TILE_SIZE}
          height={TILE_SIZE}
          draggable={false}
          loading="lazy"
          className={styles.tile}
          style={{ left: tile.left, top: tile.top }}
        />
      ))}
      {track.length > 1 ? (
        <svg className={styles.track} width={width} height={height} aria-hidden="true">
          <polyline points={path} fill="none" stroke="#ffffff" strokeWidth={7} strokeLinejoin="round" strokeLinecap="round" opacity={0.9} />
          <polyline points={path} fill="none" stroke="#2563eb" strokeWidth={4} strokeLinejoin="round" strokeLinecap="round" />
          {start ? <circle cx={start.x} cy={start.y} r={5} fill="#16a34a" stroke="#fff" strokeWidth={2} /> : null}
        </svg>
      ) : null}
      <span className={styles.pin} style={{ left: pin.x, top: pin.y }} aria-hidden="true">
        <MapPin />
      </span>
      <span className={styles.attribution}>{MAP_ATTRIBUTION}</span>
    </div>
  );
}
