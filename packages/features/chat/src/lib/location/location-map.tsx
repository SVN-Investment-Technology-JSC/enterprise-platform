'use client';

import { MapPin } from 'lucide-react';
import { useMemo } from 'react';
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
}: {
  readonly marker: LatLng;
  readonly track?: readonly LatLng[];
  readonly width: number;
  readonly height: number;
  /** Cố định mức phóng (vắng thì tự vừa các điểm). */
  readonly zoom?: number;
  readonly label?: string;
}) {
  const view = useMemo(() => {
    const fitted = fitView([marker, ...track], width, height, { single: zoom ?? 16 });
    return zoom && track.length === 0 ? { ...fitted, zoom } : fitted;
  }, [marker, track, width, height, zoom]);
  const tiles = useMemo(() => tilesFor(view), [view]);
  const pin = toPixel(marker, view);
  const path = useMemo(() => track.map((point) => toPixel(point, view)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '), [track, view]);
  const start = track.length > 1 ? toPixel(track[0]!, view) : null;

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
