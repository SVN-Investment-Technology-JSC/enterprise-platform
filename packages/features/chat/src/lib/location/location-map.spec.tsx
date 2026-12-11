/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LocationMap } from './location-map';
import { getMapProvider, messageMapUrl, pointMapUrl, resetMapProviderForTest } from './map-provider';

jest.mock('./location.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
const mockConfig = jest.fn();
jest.mock('../chat-api', () => ({ chatApi: { mapConfig: () => mockConfig() } }));

beforeEach(() => {
  jest.clearAllMocks();
  resetMapProviderForTest();
});
afterEach(cleanup);

const GOOGLE_SRC = '/api/platform/v1/chat/conversations/c1/messages/m1/map?w=260&h=150';
const marker = { lat: 21.0285, lng: 105.8542 };

describe('chọn bản đồ: Google qua máy chủ hay OpenStreetMap', () => {
  it('máy chủ báo google: dùng ảnh kiểu Google Maps lấy qua máy chủ ERP (không gọi trực tiếp Google từ trình duyệt)', async () => {
    mockConfig.mockResolvedValue({ provider: 'google' });
    render(<LocationMap marker={marker} width={260} height={150} googleSrc={GOOGLE_SRC} />);
    await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toBe(GOOGLE_SRC));
    expect(document.querySelectorAll('img')).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain('basemaps.cartocdn.com');
    expect(document.body.innerHTML).not.toContain('maps.googleapis.com');
  });

  it('máy chủ báo osm: vẽ ô OpenStreetMap kèm ghi công', async () => {
    mockConfig.mockResolvedValue({ provider: 'osm' });
    render(<LocationMap marker={marker} width={260} height={150} googleSrc={GOOGLE_SRC} />);
    await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toContain('https://basemaps.cartocdn.com/rastertiles/voyager/'));
    expect(screen.getByText('© OpenStreetMap, © CARTO')).toBeTruthy();
  });

  it('trong lúc chờ máy chủ trả lời không nháy OpenStreetMap: khung rỗng đang tải', () => {
    mockConfig.mockReturnValue(new Promise(() => undefined));
    render(<LocationMap marker={marker} width={260} height={150} googleSrc={GOOGLE_SRC} />);
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByRole('img').getAttribute('aria-busy')).toBe('true');
  });

  it('ảnh Google lỗi tải (hết hạn mức, khoá sai): tự chuyển sang OpenStreetMap', async () => {
    mockConfig.mockResolvedValue({ provider: 'google' });
    render(<LocationMap marker={marker} width={260} height={150} googleSrc={GOOGLE_SRC} />);
    const image = await waitFor(() => {
      const found = document.querySelector('img');
      if (!found || found.getAttribute('src') !== GOOGLE_SRC) throw new Error('chưa có ảnh Google');
      return found;
    });
    fireEvent.error(image);
    await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toContain('https://basemaps.cartocdn.com/rastertiles/voyager/'));
  });

  it('không có googleSrc (ví dụ bản đồ chỉ cần vẽ ô): luôn dùng OpenStreetMap, không hỏi máy chủ kiểu khác', async () => {
    mockConfig.mockResolvedValue({ provider: 'google' });
    render(<LocationMap marker={marker} width={260} height={150} />);
    await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toContain('https://basemaps.cartocdn.com/rastertiles/voyager/'));
  });

  it('mapConfig lỗi (máy chủ cũ): dùng OpenStreetMap; kết quả được nhớ, chỉ hỏi một lần', async () => {
    mockConfig.mockRejectedValue(new Error('404'));
    expect(await getMapProvider()).toBe('osm');
    expect(await getMapProvider()).toBe('osm');
    expect(mockConfig).toHaveBeenCalledTimes(1);
  });
});

describe('địa chỉ ảnh bản đồ qua máy chủ ERP', () => {
  it('ảnh của tin: đúng đường, kích thước làm tròn, version để tải lại khi vị trí đổi', () => {
    const url = new URL(messageMapUrl('c 1', 'm/1', 260.4, 150.6, '2026-12-10T08:00:00.000Z'), 'http://x');
    expect(url.pathname).toBe('/api/platform/v1/chat/conversations/c%201/messages/m%2F1/map');
    expect(url.searchParams.get('w')).toBe('260');
    expect(url.searchParams.get('h')).toBe('151');
    expect(url.searchParams.get('v')).toBe('2026-12-10T08:00:00.000Z');
  });

  it('ảnh quanh toạ độ: lat, lng, zoom, kích thước', () => {
    const url = new URL(pointMapUrl(21.0285, 105.8542, 17, 520, 260), 'http://x');
    expect(url.pathname).toBe('/api/platform/v1/chat/static-map');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ lat: '21.0285', lng: '105.8542', zoom: '17', w: '520', h: '260' });
  });
});
