import {
  applyLocationUpdate,
  buildStoredLocation,
  cleanAccuracy,
  cleanCoordinates,
  cleanLabel,
  cleanLiveMinutes,
  haversineMeters,
  isLiveNow,
  locationFallbackBody,
  locationView,
  shouldRecordPoint,
  type StoredLocation,
} from './chat-location.js';

const NOW = new Date('2026-12-10T08:00:00.000Z');
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe('hình học và kiểm dữ liệu vị trí', () => {
  it('haversine: 0 khi trùng điểm; ~111 km cho 1 độ vĩ; đối xứng', () => {
    const hanoi = { lat: 21.0285, lng: 105.8542 };
    expect(haversineMeters(hanoi, hanoi)).toBe(0);
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -2);
    const hcm = { lat: 10.8231, lng: 106.6297 };
    expect(haversineMeters(hanoi, hcm)).toBeCloseTo(haversineMeters(hcm, hanoi), 3);
    expect(haversineMeters(hanoi, hcm)).toBeGreaterThan(1_100_000);
  });

  it('toạ độ: nhận trong biên và làm tròn 6 chữ số; sai biên / không phải số thì 400', () => {
    expect(cleanCoordinates(21.02851234567, 105.85421234567)).toEqual({ lat: 21.028512, lng: 105.854212 });
    expect(cleanCoordinates(-90, 180)).toEqual({ lat: -90, lng: 180 });
    for (const [lat, lng] of [[91, 0], [0, 181], [-91, 0], ['1', 2], [Number.NaN, 0], [null, 0], [0, Infinity]]) {
      expect(() => cleanCoordinates(lat, lng)).toThrow();
    }
  });

  it('sai số, nhãn, thời lượng', () => {
    expect(cleanAccuracy(undefined)).toBeNull();
    expect(cleanAccuracy(12.6)).toBe(13);
    expect(() => cleanAccuracy(-1)).toThrow();
    expect(cleanLabel('  Văn phòng \n 12   Nguyễn Huệ ')).toBe('Văn phòng 12 Nguyễn Huệ');
    expect(cleanLabel('   ')).toBeNull();
    expect(() => cleanLabel('x'.repeat(121))).toThrow();
    expect(() => cleanLabel(5)).toThrow();
    expect(cleanLiveMinutes(undefined)).toBeNull();
    for (const ok of [15, 60, 480]) expect(cleanLiveMinutes(ok)).toBe(ok);
    for (const bad of [10, 0, 1000, '15', Number.NaN]) expect(() => cleanLiveMinutes(bad)).toThrow();
  });

  it('chữ dự phòng cho bản app cũ: dòng đầu là phần xem trước, có link bản đồ', () => {
    expect(locationFallbackBody({ lat: 21.0285, lng: 105.8542, label: 'Văn phòng', live: false })).toBe('Vị trí: Văn phòng\nhttps://www.google.com/maps?q=21.028500,105.854200');
    expect(locationFallbackBody({ lat: 1, lng: 2, label: null, live: true })).toBe('Vị trí trực tiếp\nhttps://www.google.com/maps?q=1.000000,2.000000');
  });
});

describe('dựng và cập nhật vị trí', () => {
  it('vị trí tĩnh: không có hạn; trực tiếp: hạn đúng số phút', () => {
    const fixed = buildStoredLocation({ lat: 10, lng: 20, label: 'Kho A' }, NOW);
    expect(fixed.live).toBe(false);
    expect(fixed.stored).toMatchObject({ lat: 10, lng: 20, label: 'Kho A', liveUntil: null, endedAt: null, distanceMeters: 0, accuracy: null });
    const live = buildStoredLocation({ lat: 10, lng: 20, liveMinutes: 60, accuracy: 8 }, NOW);
    expect(live.live).toBe(true);
    expect(live.stored.liveUntil).toBe('2026-12-10T09:00:00.000Z');
    expect(live.stored.accuracy).toBe(8);
    expect(() => buildStoredLocation(undefined, NOW)).toThrow();
  });

  const start = (): StoredLocation => buildStoredLocation({ lat: 10, lng: 20, liveMinutes: 15 }, NOW).stored;

  it('isLiveNow / locationView: còn hạn và chưa dừng mới "live"; vị trí tĩnh không bao giờ live', () => {
    const stored = start();
    expect(isLiveNow(stored, at(60))).toBe(true);
    expect(isLiveNow(stored, at(16 * 60))).toBe(false);
    expect(isLiveNow({ ...stored, endedAt: at(30).toISOString() }, at(60))).toBe(false);
    expect(isLiveNow(buildStoredLocation({ lat: 1, lng: 2 }, NOW).stored, at(1))).toBe(false);
    expect(locationView(stored, at(60)).live).toBe(true);
    expect(locationView(stored, at(1000)).live).toBe(false);
  });

  it('cập nhật: đến quá dày (dưới 5 giây) bị bỏ qua; hết hạn / đã dừng thì kết thúc', () => {
    const stored = start();
    expect(applyLocationUpdate(stored, { lat: 10.001, lng: 20, accuracy: null }, at(2)).kind).toBe('throttled');
    expect(applyLocationUpdate(stored, { lat: 10.001, lng: 20, accuracy: null }, at(20 * 60)).kind).toBe('ended');
    expect(applyLocationUpdate({ ...stored, endedAt: at(10).toISOString() }, { lat: 10, lng: 20, accuracy: null }, at(30)).kind).toBe('ended');
  });

  it('cập nhật: đổi toạ độ, cộng quãng đường; nhiễu dưới 3 m không cộng', () => {
    const stored = start();
    const moved = applyLocationUpdate(stored, { lat: 10.001, lng: 20, accuracy: 5 }, at(10));
    expect(moved.kind).toBe('updated');
    if (moved.kind !== 'updated') return;
    expect(moved.stored).toMatchObject({ lat: 10.001, lng: 20, accuracy: 5, updatedAt: at(10).toISOString() });
    expect(moved.stored.distanceMeters).toBeCloseTo(111.2, 0);
    const jitter = applyLocationUpdate(moved.stored, { lat: 10.001005, lng: 20, accuracy: 5 }, at(20));
    expect(jitter.kind === 'updated' && jitter.stored.distanceMeters).toBe(moved.stored.distanceMeters);
  });

  it('ghi điểm hành trình khi đi đủ xa (5 m) hoặc đã quá 60 giây; điểm đầu luôn ghi', () => {
    const last = { lat: 10, lng: 20, at: NOW.toISOString() };
    expect(shouldRecordPoint(null, { lat: 10, lng: 20 }, NOW)).toBe(true);
    expect(shouldRecordPoint(last, { lat: 10, lng: 20 }, at(10))).toBe(false);
    expect(shouldRecordPoint(last, { lat: 10.0001, lng: 20 }, at(10))).toBe(true);
    expect(shouldRecordPoint(last, { lat: 10, lng: 20 }, at(61))).toBe(true);
  });
});
