import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { ChatService, type ChatDatabases, type ChatStorage } from './chat.service.js';
import {
  buildStaticMapUrl,
  clampMapSize,
  clampScale,
  clampZoom,
  encodePolyline,
  mapProviderOf,
  STATIC_MAP_MAX,
  STATIC_MAP_MAX_PATH_POINTS,
  thinPath,
} from './chat-static-map.js';

describe('bản đồ kiểu Google (Static Maps)', () => {
  it('encodePolyline đúng ví dụ chính thức của Google', () => {
    expect(
      encodePolyline([
        { lat: 38.5, lng: -120.2 },
        { lat: 40.7, lng: -120.95 },
        { lat: 43.252, lng: -126.453 },
      ]),
    ).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(encodePolyline([])).toBe('');
  });

  it('thinPath giữ điểm đầu và cuối, không vượt giới hạn', () => {
    const points = Array.from({ length: 1000 }, (_, index) => ({ lat: index / 1000, lng: 0, at: String(index) }));
    const out = thinPath(points);
    expect(out).toHaveLength(STATIC_MAP_MAX_PATH_POINTS);
    expect(out[0]).toBe(points[0]);
    expect(out.at(-1)).toBe(points.at(-1));
    expect(thinPath(points.slice(0, 5))).toHaveLength(5);
  });

  it('chọn nhà cung cấp theo khoá: có khoá (không rỗng) là google, không thì osm', () => {
    expect(mapProviderOf({ GOOGLE_MAPS_API_KEY: 'abc' } as NodeJS.ProcessEnv)).toBe('google');
    expect(mapProviderOf({ GOOGLE_MAPS_API_KEY: '   ' } as NodeJS.ProcessEnv)).toBe('osm');
    expect(mapProviderOf({} as NodeJS.ProcessEnv)).toBe('osm');
  });

  it('kẹp kích thước, mức phóng, scale vào giới hạn của Google', () => {
    expect(clampMapSize('5000', '10')).toEqual({ width: STATIC_MAP_MAX, height: 80 });
    expect(clampMapSize(undefined, 'x')).toEqual({ width: 320, height: 200 });
    expect(clampZoom('99')).toBe(20);
    expect(clampZoom('1')).toBe(2);
    expect(clampZoom(undefined, 17)).toBe(17);
    expect(clampScale('2')).toBe(2);
    expect(clampScale('7')).toBe(2);
    expect(clampScale('0')).toBe(1);
  });

  it('địa chỉ vị trí tĩnh: tâm, mức phóng, ghim đỏ, ngôn ngữ Việt, khoá', () => {
    const url = new URL(buildStaticMapUrl({ width: 260, height: 150, scale: 2, marker: { lat: 21.0285, lng: 105.8542 }, zoom: 17 }, 'KEY123'));
    expect(url.origin + url.pathname).toBe('https://maps.googleapis.com/maps/api/staticmap');
    expect(url.searchParams.get('size')).toBe('260x150');
    expect(url.searchParams.get('scale')).toBe('2');
    expect(url.searchParams.get('center')).toBe('21.028500,105.854200');
    expect(url.searchParams.get('zoom')).toBe('17');
    expect(url.searchParams.get('language')).toBe('vi');
    expect(url.searchParams.getAll('markers')).toEqual(['color:red|21.028500,105.854200']);
    expect(url.searchParams.get('path')).toBeNull();
    expect(url.searchParams.get('key')).toBe('KEY123');
  });

  it('địa chỉ hành trình: đường mã hoá, ghim xanh ở điểm đầu, ghim đỏ ở hiện tại, không ép tâm/phóng (Google tự vừa)', () => {
    const path = [
      { lat: 10, lng: 20, at: 'a' },
      { lat: 10.001, lng: 20.001, at: 'b' },
    ];
    const url = new URL(buildStaticMapUrl({ width: 560, height: 360, marker: { lat: 10.001, lng: 20.001 }, path }, 'K'));
    expect(url.searchParams.get('path')).toBe(`color:0x2563ebff|weight:5|enc:${encodePolyline(path)}`);
    expect(url.searchParams.getAll('markers')).toEqual(['color:green|size:small|10.000000,20.000000', 'color:red|10.001000,20.001000']);
    expect(url.searchParams.get('center')).toBeNull();
    expect(url.searchParams.get('zoom')).toBeNull();
  });

  it('chỉ một điểm hành trình thì coi như vị trí tĩnh (có tâm và mức phóng)', () => {
    const url = new URL(buildStaticMapUrl({ width: 200, height: 200, marker: { lat: 1, lng: 2 }, path: [{ lat: 1, lng: 2, at: 'a' }] }, 'K'));
    expect(url.searchParams.get('center')).toBe('1.000000,2.000000');
    expect(url.searchParams.get('path')).toBeNull();
  });
});

describe('ChatService: ảnh bản đồ qua máy chủ', () => {
  const user = { userId: 'u1', tenantId: 't1', displayName: 'U', email: 'u@x', roles: [], permissions: [], sessionId: 's' } as unknown as TenantUserPrincipal;
  const saved = process.env['GOOGLE_MAPS_API_KEY'];
  afterEach(() => {
    if (saved === undefined) delete process.env['GOOGLE_MAPS_API_KEY'];
    else process.env['GOOGLE_MAPS_API_KEY'] = saved;
  });

  const image = (init: { ok?: boolean; type?: string; bytes?: number } = {}) =>
    ({ ok: init.ok ?? true, headers: { get: () => init.type ?? 'image/png' }, arrayBuffer: async () => new ArrayBuffer(init.bytes ?? 10) }) as unknown as Response;
  const make = (fetcher: jest.Mock) =>
    new ChatService({} as ChatDatabases, {} as ChatStorage, () => new Date('2026-12-10T08:00:00Z'), undefined, undefined, fetcher as never);

  it('chưa có khoá: mapConfig báo osm; xin ảnh thì 404 (client dùng ô OpenStreetMap)', async () => {
    delete process.env['GOOGLE_MAPS_API_KEY'];
    const fetcher = jest.fn();
    const chat = make(fetcher);
    expect(chat.mapConfig()).toEqual({ provider: 'osm' });
    await expect(chat.staticMapAt(user, { lat: 1, lng: 2 })).rejects.toMatchObject({ status: 404 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('có khoá: mapConfig báo google; ảnh lấy qua Google, khoá chỉ nằm trong địa chỉ gửi đi, kích thước bị kẹp', async () => {
    process.env['GOOGLE_MAPS_API_KEY'] = 'SECRET-KEY';
    const fetcher = jest.fn().mockResolvedValue(image());
    const chat = make(fetcher);
    expect(chat.mapConfig()).toEqual({ provider: 'google' });
    const result = await chat.staticMapAt(user, { lat: '21.0285', lng: '105.8542', w: '9999', h: '150', zoom: '17' });
    expect(result.contentType).toBe('image/png');
    expect(result.body).toHaveLength(10);
    const calledUrl = new URL(fetcher.mock.calls[0]![0] as string);
    expect(calledUrl.searchParams.get('key')).toBe('SECRET-KEY');
    expect(calledUrl.searchParams.get('size')).toBe(`${STATIC_MAP_MAX}x150`);
    expect(JSON.stringify(result)).not.toContain('SECRET-KEY');
  });

  it('toạ độ sai bị từ chối trước khi gọi Google', async () => {
    process.env['GOOGLE_MAPS_API_KEY'] = 'K';
    const fetcher = jest.fn();
    await expect(make(fetcher).staticMapAt(user, { lat: 'abc', lng: 2 })).rejects.toMatchObject({ status: 400 });
    await expect(make(fetcher).staticMapAt(user, { lat: 100, lng: 2 })).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('Google lỗi / không trả ảnh / mạng đứt: 503 với lời báo chung, không lộ khoá hay địa chỉ', async () => {
    process.env['GOOGLE_MAPS_API_KEY'] = 'SECRET-KEY';
    for (const fetcher of [
      jest.fn().mockResolvedValue(image({ ok: false })),
      jest.fn().mockResolvedValue(image({ type: 'application/json' })),
      jest.fn().mockResolvedValue(image({ bytes: 3 * 1024 * 1024 })),
      jest.fn().mockRejectedValue(new Error('https://maps.googleapis.com/...key=SECRET-KEY ECONNRESET')),
    ]) {
      const error = await make(fetcher).staticMapAt(user, { lat: 1, lng: 2 }).then(() => null, (e: { status?: number; message?: string }) => e);
      expect(error).toMatchObject({ status: 503 });
      expect(String(error?.message)).not.toContain('SECRET-KEY');
    }
  });

  it('giới hạn 120 ảnh mỗi phút cho một người', async () => {
    process.env['GOOGLE_MAPS_API_KEY'] = 'K';
    const chat = make(jest.fn().mockImplementation(async () => image()));
    for (let index = 0; index < 120; index += 1) await chat.staticMapAt(user, { lat: 1, lng: 2 });
    await expect(chat.staticMapAt(user, { lat: 1, lng: 2 })).rejects.toMatchObject({ status: 429 });
  });
});
