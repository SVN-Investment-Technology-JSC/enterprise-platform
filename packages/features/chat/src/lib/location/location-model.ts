import type { ChatLocationMeta, ChatLocationPoint } from '@enterprise-platform/contracts-chat';

/**
 * Chia sẻ vị trí / hành trình trong chat (web và trợ lý máy tính): phần thuần, không phụ thuộc React hay trình duyệt.
 * Bản đồ dựng từ ô CARTO Voyager (dữ liệu OpenStreetMap) (Web Mercator, ô 256 điểm): đổi toạ độ ↔ điểm ảnh, chọn mức phóng vừa các điểm của hành trình.
 */

export const TILE_SIZE = 256;
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 18;
/** Ô bản đồ kiểu Google (CARTO Voyager, dữ liệu OpenStreetMap): chỉ tải ô đang xem, không tải hàng loạt, ghi công ở góc bản đồ. */
export const TILE_URL = 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png';
export const MAP_ATTRIBUTION = '© OpenStreetMap, © CARTO';

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

/** Điểm ảnh trong "thế giới" ở mức phóng `zoom` (0,0 là góc tây-bắc). */
export function project(point: LatLng, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * 2 ** zoom;
  const lat = Math.max(-85.0511, Math.min(85.0511, point.lat));
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((point.lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

export interface MapView {
  readonly center: LatLng;
  readonly zoom: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacedTile {
  readonly key: string;
  readonly url: string;
  readonly left: number;
  readonly top: number;
}

/** Các ô cần để phủ khung `width` x `height` quanh `center`, kèm vị trí (điểm ảnh trong khung). Kinh độ quay vòng theo trục x. */
export function tilesFor(view: MapView): PlacedTile[] {
  const origin = project(view.center, view.zoom);
  const left = origin.x - view.width / 2;
  const top = origin.y - view.height / 2;
  const n = 2 ** view.zoom;
  const tiles: PlacedTile[] = [];
  for (let tx = Math.floor(left / TILE_SIZE); tx <= Math.floor((left + view.width) / TILE_SIZE); tx += 1) {
    for (let ty = Math.floor(top / TILE_SIZE); ty <= Math.floor((top + view.height) / TILE_SIZE); ty += 1) {
      if (ty < 0 || ty >= n) continue;
      const wrapped = ((tx % n) + n) % n;
      tiles.push({
        key: `${view.zoom}/${wrapped}/${ty}@${tx}`,
        url: TILE_URL.replace('{z}', String(view.zoom)).replace('{x}', String(wrapped)).replace('{y}', String(ty)),
        left: Math.round(tx * TILE_SIZE - left),
        top: Math.round(ty * TILE_SIZE - top),
      });
    }
  }
  return tiles;
}

/** Điểm ảnh của một toạ độ trong khung của `view`. */
export function toPixel(point: LatLng, view: MapView): { x: number; y: number } {
  const origin = project(view.center, view.zoom);
  const at = project(point, view.zoom);
  return { x: at.x - origin.x + view.width / 2, y: at.y - origin.y + view.height / 2 };
}

/** Mức phóng lớn nhất mà mọi điểm còn nằm trong khung (chừa `padding` điểm ảnh mỗi cạnh); một điểm duy nhất thì dùng `single`. */
export function fitView(points: readonly LatLng[], width: number, height: number, options: { padding?: number; single?: number } = {}): MapView {
  const padding = options.padding ?? 24;
  const single = options.single ?? 16;
  if (points.length === 0) return { center: { lat: 16, lng: 106 }, zoom: 5, width, height };
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const box = { n: Math.max(...lats), s: Math.min(...lats), e: Math.max(...lngs), w: Math.min(...lngs) };
  const center: LatLng = { lat: (box.n + box.s) / 2, lng: (box.e + box.w) / 2 };
  if (points.length === 1 || (box.n === box.s && box.e === box.w)) return { center, zoom: single, width, height };
  for (let zoom = MAX_ZOOM; zoom >= MIN_ZOOM; zoom -= 1) {
    const nw = project({ lat: box.n, lng: box.w }, zoom);
    const se = project({ lat: box.s, lng: box.e }, zoom);
    if (se.x - nw.x <= width - padding * 2 && se.y - nw.y <= height - padding * 2) return { center, zoom, width, height };
  }
  return { center, zoom: MIN_ZOOM, width, height };
}

/** Làm thưa hành trình về tối đa `max` điểm (giữ điểm đầu và cuối) để vẽ nhanh. */
export function simplify(points: readonly ChatLocationPoint[], max = 400): readonly ChatLocationPoint[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out: ChatLocationPoint[] = [];
  for (let index = 0; index < max; index += 1) out.push(points[Math.round(index * step)]!);
  return out;
}

/** "850 m", "2,4 km", "12 km". */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters < 1000) return `${Math.round(meters)} m`;
  const km = meters / 1000;
  return `${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km`;
}

/** "5 phút", "1 giờ 20 phút". */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60));
  if (total < 1) return 'dưới 1 phút';
  if (total < 60) return `${total} phút`;
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return minutes === 0 ? `${hours} giờ` : `${hours} giờ ${minutes} phút`;
}

/** Thời gian còn lại của chia sẻ trực tiếp ("còn 42 phút"), hoặc null khi không còn live. */
export function remainingText(location: Pick<ChatLocationMeta, 'live' | 'liveUntil'>, nowMs: number): string | null {
  if (!location.live || !location.liveUntil) return null;
  const left = Date.parse(location.liveUntil) - nowMs;
  if (!Number.isFinite(left) || left <= 0) return null;
  return `còn ${formatDuration(left / 1000)}`;
}

/** Dòng trạng thái của thẻ vị trí. */
export function locationStatus(location: ChatLocationMeta, nowMs: number): string {
  if (!location.liveUntil) return 'Vị trí đã gửi';
  if (location.endedAt) return 'Đã dừng chia sẻ trực tiếp';
  const remaining = remainingText(location, nowMs);
  return remaining ? `Đang chia sẻ trực tiếp, ${remaining}` : 'Đã hết thời gian chia sẻ trực tiếp';
}

/** Chữ toạ độ ngắn: "21.02850, 105.85420". */
export function coordinatesText(point: LatLng): string {
  return `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
}

/** Mở trong ứng dụng bản đồ (Google Maps) / OpenStreetMap. */
export function googleMapsLink(point: LatLng): string {
  return `https://www.google.com/maps?q=${point.lat.toFixed(6)},${point.lng.toFixed(6)}`;
}

export function openStreetMapLink(point: LatLng): string {
  return `https://www.openstreetmap.org/?mlat=${point.lat.toFixed(6)}&mlon=${point.lng.toFixed(6)}#map=17/${point.lat.toFixed(6)}/${point.lng.toFixed(6)}`;
}

/** Chỉ đường từ vị trí hiện tại tới điểm đó (Google Maps). */
export function directionsLink(point: LatLng): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${point.lat.toFixed(6)},${point.lng.toFixed(6)}`;
}

/**
 * Phần chữ NGƯỜI GỬI tự nhập trong tin vị trí: `body` của máy chủ là chữ người gửi + hai dòng dự phòng cho bản app cũ ("Vị trí: ..." và link bản đồ);
 * thẻ vị trí đã hiện hai dòng đó nên bỏ chúng đi.
 */
export function typedTextOfLocationMessage(body: string): string {
  const lines = body.split('\n');
  return lines.length <= 2 ? '' : lines.slice(0, -2).join('\n').trim();
}
