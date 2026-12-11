import type { ChatLocationMeta } from '@enterprise-platform/contracts-chat';
import {
  coordinatesText,
  directionsLink,
  fitView,
  formatDistance,
  formatDuration,
  googleMapsLink,
  locationStatus,
  openStreetMapLink,
  project,
  remainingText,
  simplify,
  TILE_SIZE,
  tilesFor,
  toPixel,
  typedTextOfLocationMessage,
} from './location-model';

const base: ChatLocationMeta = {
  lat: 21.0285,
  lng: 105.8542,
  accuracy: 10,
  label: null,
  startedAt: '2026-12-10T08:00:00.000Z',
  updatedAt: '2026-12-10T08:05:00.000Z',
  liveUntil: null,
  endedAt: null,
  live: false,
  distanceMeters: 0,
};

describe('chiếu bản đồ và ô OpenStreetMap', () => {
  it('project: (0,0) ở giữa thế giới; kinh -180 là x=0; vĩ bắc nằm trên (y nhỏ hơn)', () => {
    const middle = project({ lat: 0, lng: 0 }, 1);
    expect(middle.x).toBeCloseTo(TILE_SIZE, 6);
    expect(middle.y).toBeCloseTo(TILE_SIZE, 6);
    expect(project({ lat: 0, lng: -180 }, 3).x).toBe(0);
    expect(project({ lat: 60, lng: 0 }, 2).y).toBeLessThan(project({ lat: 0, lng: 0 }, 2).y);
  });

  it('toPixel: tâm nằm giữa khung; đi về phía đông thì x tăng, đi về phía bắc thì y giảm', () => {
    const view = { center: { lat: 21, lng: 105 }, zoom: 16, width: 400, height: 300 };
    expect(toPixel(view.center, view)).toEqual({ x: 200, y: 150 });
    expect(toPixel({ lat: 21, lng: 105.001 }, view).x).toBeGreaterThan(200);
    expect(toPixel({ lat: 21.001, lng: 105 }, view).y).toBeLessThan(150);
  });

  it('tilesFor: phủ kín khung, đúng địa chỉ ô, ô đầu nằm tại hoặc trước góc khung', () => {
    const view = { center: { lat: 21.0285, lng: 105.8542 }, zoom: 16, width: 300, height: 200 };
    const tiles = tilesFor(view);
    expect(tiles.length).toBeGreaterThanOrEqual(4);
    const origin = project(view.center, 16);
    const x = Math.floor(origin.x / TILE_SIZE);
    const y = Math.floor(origin.y / TILE_SIZE);
    expect(tiles.map((tile) => tile.url)).toContain(`https://basemaps.cartocdn.com/rastertiles/voyager/16/${x}/${y}.png`);
    const minLeft = Math.min(...tiles.map((tile) => tile.left));
    const maxRight = Math.max(...tiles.map((tile) => tile.left + TILE_SIZE));
    expect(minLeft).toBeLessThanOrEqual(0);
    expect(maxRight).toBeGreaterThanOrEqual(300);
  });

  it('tilesFor: kinh độ quay vòng, bỏ ô ngoài cực', () => {
    const wrap = tilesFor({ center: { lat: 0, lng: 179.9999 }, zoom: 3, width: 600, height: 200 });
    expect(wrap.some((tile) => tile.url.endsWith('/3/0/3.png') || tile.url.endsWith('/3/0/4.png'))).toBe(true);
    const polar = tilesFor({ center: { lat: 85, lng: 0 }, zoom: 2, width: 200, height: 900 });
    expect(polar.every((tile) => !/\/-\d/.test(tile.url))).toBe(true);
  });

  it('fitView: một điểm dùng mức phóng đơn; nhiều điểm xa nhau thì thu nhỏ để vừa khung', () => {
    expect(fitView([{ lat: 10, lng: 106 }], 300, 200).zoom).toBe(16);
    expect(fitView([{ lat: 10, lng: 106 }], 300, 200, { single: 17 }).zoom).toBe(17);
    const near = fitView([{ lat: 21.0285, lng: 105.8542 }, { lat: 21.0295, lng: 105.8552 }], 300, 200);
    const far = fitView([{ lat: 21.0285, lng: 105.8542 }, { lat: 10.8231, lng: 106.6297 }], 300, 200);
    expect(far.zoom).toBeLessThan(near.zoom);
    for (const point of [{ lat: 21.0285, lng: 105.8542 }, { lat: 10.8231, lng: 106.6297 }]) {
      const pixel = toPixel(point, far);
      expect(pixel.x).toBeGreaterThanOrEqual(0);
      expect(pixel.x).toBeLessThanOrEqual(300);
      expect(pixel.y).toBeGreaterThanOrEqual(0);
      expect(pixel.y).toBeLessThanOrEqual(200);
    }
    expect(fitView([], 300, 200).zoom).toBe(5);
  });

  it('simplify: giữ điểm đầu và cuối, không vượt quá giới hạn', () => {
    const points = Array.from({ length: 1000 }, (_, index) => ({ lat: index, lng: index, at: String(index) }));
    const out = simplify(points, 100);
    expect(out).toHaveLength(100);
    expect(out[0]).toBe(points[0]);
    expect(out.at(-1)).toBe(points.at(-1));
    expect(simplify(points.slice(0, 10), 100)).toHaveLength(10);
  });
});

describe('chữ hiển thị', () => {
  it('formatDistance / formatDuration', () => {
    expect(formatDistance(0)).toBe('0 m');
    expect(formatDistance(850.4)).toBe('850 m');
    expect(formatDistance(2400)).toBe('2,4 km');
    expect(formatDistance(12_340)).toBe('12 km');
    expect(formatDistance(-5)).toBe('0 m');
    expect(formatDuration(20)).toBe('dưới 1 phút');
    expect(formatDuration(5 * 60)).toBe('5 phút');
    expect(formatDuration(3600)).toBe('1 giờ');
    expect(formatDuration(80 * 60)).toBe('1 giờ 20 phút');
  });

  it('locationStatus / remainingText theo từng trạng thái', () => {
    const now = Date.parse('2026-12-10T08:10:00.000Z');
    expect(locationStatus(base, now)).toBe('Vị trí đã gửi');
    const live = { ...base, liveUntil: '2026-12-10T09:00:00.000Z', live: true };
    expect(locationStatus(live, now)).toBe('Đang chia sẻ trực tiếp, còn 50 phút');
    expect(remainingText(live, now)).toBe('còn 50 phút');
    expect(locationStatus({ ...live, endedAt: '2026-12-10T08:08:00.000Z', live: false }, now)).toBe('Đã dừng chia sẻ trực tiếp');
    expect(locationStatus({ ...live, live: false }, now)).toBe('Đã hết thời gian chia sẻ trực tiếp');
    expect(remainingText(base, now)).toBeNull();
  });

  it('liên kết bản đồ và toạ độ', () => {
    const point = { lat: 21.0285, lng: 105.8542 };
    expect(coordinatesText(point)).toBe('21.02850, 105.85420');
    expect(googleMapsLink(point)).toBe('https://www.google.com/maps?q=21.028500,105.854200');
    expect(directionsLink(point)).toContain('destination=21.028500,105.854200');
    expect(openStreetMapLink(point)).toContain('mlat=21.028500&mlon=105.854200');
  });

  it('chữ người gửi tự nhập trong tin vị trí: bỏ hai dòng dự phòng', () => {
    expect(typedTextOfLocationMessage('Vị trí: Kho A\nhttps://www.google.com/maps?q=1,2')).toBe('');
    expect(typedTextOfLocationMessage('Tôi đang đến\nVị trí trực tiếp\nhttps://www.google.com/maps?q=1,2')).toBe('Tôi đang đến');
    expect(typedTextOfLocationMessage('Dòng 1\nDòng 2\nVị trí\nhttps://x')).toBe('Dòng 1\nDòng 2');
  });
});
