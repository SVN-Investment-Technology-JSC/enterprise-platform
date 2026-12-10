import type { ChatLocationPoint } from '@enterprise-platform/contracts-chat';

/**
 * Bản đồ kiểu Google Maps cho thẻ vị trí / hành trình trong chat, qua Google Static Maps API. Máy chủ làm TRUNG GIAN: khoá API (`GOOGLE_MAPS_API_KEY`)
 * chỉ nằm ở môi trường máy chủ, không bao giờ xuống trình duyệt / app; client chỉ gọi đường của ERP (có đăng nhập) để lấy ảnh. Chưa đặt khoá thì
 * `mapConfig` báo `osm` và client tự dùng ô OpenStreetMap.
 */

export const STATIC_MAP_ENDPOINT = 'https://maps.googleapis.com/maps/api/staticmap';
/** Kích thước tối đa của Static Maps (điểm ảnh, trước `scale`). */
export const STATIC_MAP_MAX = 640;
export const STATIC_MAP_MIN = 80;
/** Số điểm tối đa của đường đi gửi sang Google (URL tối đa ~16 KB). */
export const STATIC_MAP_MAX_PATH_POINTS = 300;

export type MapProvider = 'google' | 'osm';

/** Nhà cung cấp bản đồ theo cấu hình môi trường. */
export function mapProviderOf(env: NodeJS.ProcessEnv): MapProvider {
  return env['GOOGLE_MAPS_API_KEY']?.trim() ? 'google' : 'osm';
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const parsed = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
};

export function clampMapSize(width: unknown, height: unknown): { width: number; height: number } {
  return { width: clampInt(width, STATIC_MAP_MIN, STATIC_MAP_MAX, 320), height: clampInt(height, STATIC_MAP_MIN, STATIC_MAP_MAX, 200) };
}

export function clampZoom(value: unknown, fallback = 16): number {
  return clampInt(value, 2, 20, fallback);
}

export function clampScale(value: unknown): 1 | 2 {
  return clampInt(value, 1, 2, 1) === 2 ? 2 : 1;
}

/** Mã hoá đường đi theo thuật toán "Encoded Polyline" của Google (độ chính xác 5 chữ số thập phân). */
export function encodePolyline(points: ReadonlyArray<{ readonly lat: number; readonly lng: number }>): string {
  let out = '';
  let lastLat = 0;
  let lastLng = 0;
  const push = (delta: number) => {
    let value = delta < 0 ? ~(delta << 1) : delta << 1;
    while (value >= 0x20) {
      out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    out += String.fromCharCode(value + 63);
  };
  for (const point of points) {
    const lat = Math.round(point.lat * 1e5);
    const lng = Math.round(point.lng * 1e5);
    push(lat - lastLat);
    push(lng - lastLng);
    lastLat = lat;
    lastLng = lng;
  }
  return out;
}

/** Làm thưa đường đi về tối đa `max` điểm (giữ đầu và cuối). */
export function thinPath<T>(points: readonly T[], max = STATIC_MAP_MAX_PATH_POINTS): readonly T[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, index) => points[Math.round(index * step)]!);
}

export interface StaticMapRequest {
  readonly width: number;
  readonly height: number;
  readonly scale?: 1 | 2;
  /** Ghim chính (vị trí hiện tại). */
  readonly marker: { readonly lat: number; readonly lng: number };
  /** Mức phóng; vắng thì Google tự vừa các điểm (ghim + đường đi). */
  readonly zoom?: number;
  /** Hành trình đã đi (từ điểm đầu); có từ 2 điểm thì vẽ đường và ghim xanh ở điểm đầu. */
  readonly path?: readonly ChatLocationPoint[];
}

const coord = (value: number) => value.toFixed(6);

/** Địa chỉ yêu cầu Google Static Maps (chứa khoá: CHỈ dùng phía máy chủ, không trả cho client, không ghi log). */
export function buildStaticMapUrl(request: StaticMapRequest, key: string): string {
  const params = new URLSearchParams();
  params.set('size', `${request.width}x${request.height}`);
  params.set('scale', String(request.scale ?? 1));
  params.set('maptype', 'roadmap');
  params.set('language', 'vi');
  params.set('region', 'VN');
  const path = request.path && request.path.length >= 2 ? thinPath(request.path) : null;
  if (path) {
    params.append('path', `color:0x2563ebff|weight:5|enc:${encodePolyline(path)}`);
    const first = path[0]!;
    params.append('markers', `color:green|size:small|${coord(first.lat)},${coord(first.lng)}`);
  } else {
    params.set('zoom', String(request.zoom ?? 16));
    params.set('center', `${coord(request.marker.lat)},${coord(request.marker.lng)}`);
  }
  params.append('markers', `color:red|${coord(request.marker.lat)},${coord(request.marker.lng)}`);
  params.set('key', key);
  return `${STATIC_MAP_ENDPOINT}?${params.toString()}`;
}
