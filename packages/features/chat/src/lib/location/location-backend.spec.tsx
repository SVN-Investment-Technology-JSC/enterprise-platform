/** @jest-environment jsdom */
import type { ChatLocationMeta, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { LocationCard } from './location-card';
import { LocationBackendProvider, locationRequest, startLiveIfNeeded, useChannelLocationBackend, type LocationApi, type LocationBackend } from './location-backend';
import { liveLocation, liveLocationFor } from './live-location';
import { STORAGE_KEY } from './live-location-manager';
import { resetMapProviderForTest } from './map-provider';

jest.mock('./location.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
const mockInternalStop = jest.fn();
jest.mock('../chat-api', () => ({
  chatApi: {
    stopLocation: (...args: unknown[]) => mockInternalStop(...args),
    locationTrail: jest.fn(),
    updateLocation: jest.fn(),
    mapConfig: () => Promise.resolve({ provider: 'google' }),
  },
}));
const mockToast = { info: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({ useRealtimeEvent: jest.fn(), toast: { info: (...a: unknown[]) => mockToast.info(...a), error: (...a: unknown[]) => mockToast.error(...a) } }));

const geo = { watchPosition: jest.fn(() => 7), clearWatch: jest.fn() };
Object.defineProperty(window.navigator, 'geolocation', { value: geo, configurable: true });

const meta = (over: Partial<ChatLocationMeta> = {}): ChatLocationMeta => ({
  lat: 21.0285, lng: 105.8542, accuracy: 12, label: 'Kho', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  liveUntil: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, live: true, distanceMeters: 0, ...over,
});
const message = (loc: ChatLocationMeta, id = 'm1'): ChatMessageView => ({
  id, conversationId: 'c1', senderId: 'u1', kind: 'text', body: 'Vị trí trực tiếp: Kho', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null,
  location: loc, clientId: null, isEdited: false, isDeleted: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

function channelApi(): LocationApi & { [K in keyof LocationApi]: jest.Mock } {
  return { update: jest.fn().mockResolvedValue({ live: true }), stop: jest.fn().mockResolvedValue({}), trail: jest.fn().mockResolvedValue({ points: [], location: meta() }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetMapProviderForTest('google');
  window.localStorage.clear();
});
afterEach(cleanup);

describe('kênh vị trí của chat khách (Connect)', () => {
  it('thẻ vị trí trong khung chat khách: Dừng chia sẻ gọi API của kênh, không gọi chat nội bộ; bản đồ vẽ bằng OpenStreetMap (không ảnh Google của chat nội bộ)', async () => {
    const api = channelApi();
    const backend: LocationBackend = { manager: liveLocationFor('test-a', api), stop: api.stop, trail: api.trail };
    render(
      <LocationBackendProvider value={backend}>
        <LocationCard message={message(meta())} mine />
      </LocationBackendProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Dừng chia sẻ/ }));
    await waitFor(() => expect(api.stop).toHaveBeenCalledWith('c1', 'm1'));
    expect(mockInternalStop).not.toHaveBeenCalled();
    expect(document.querySelector('img')?.getAttribute('src') ?? '').not.toContain('/api/platform/v1/chat/');
  });

  it('hộp Hành trình lấy điểm qua API của kênh', async () => {
    const api = channelApi();
    const backend: LocationBackend = { manager: liveLocationFor('test-b', api), stop: api.stop, trail: api.trail };
    render(
      <LocationBackendProvider value={backend}>
        <LocationCard message={message(meta())} mine={false} />
      </LocationBackendProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Hành trình/ }));
    await waitFor(() => expect(api.trail).toHaveBeenCalledWith('c1', 'm1'));
  });

  it('ngoài Provider vẫn là chat nội bộ (không đổi hành vi cũ)', async () => {
    mockInternalStop.mockResolvedValue({});
    render(<LocationCard message={message(meta())} mine />);
    fireEvent.click(screen.getByRole('button', { name: /Dừng chia sẻ/ }));
    await waitFor(() => expect(mockInternalStop).toHaveBeenCalledWith('c1', 'm1'));
  });

  it('mỗi kênh một bộ theo dõi và một khoá lưu trình duyệt; bắt đầu chia sẻ sau khi gửi tin trực tiếp, tin tĩnh thì không', () => {
    const api = channelApi();
    const { result } = renderHook(() => useChannelLocationBackend('connect:abc', api));
    expect(result.current.manager).not.toBe(liveLocation());
    expect(liveLocationFor('connect:abc', channelApi())).toBe(result.current.manager);
    expect(startLiveIfNeeded(result.current, message(meta({ live: false, liveUntil: null }), 'm-static'))).toBeNull();
    expect(result.current.manager.isSharing('m-static')).toBe(false);
    expect(startLiveIfNeeded(result.current, message(meta(), 'm-live'))).toBeNull();
    expect(result.current.manager.isSharing('m-live')).toBe(true);
    expect(geo.watchPosition).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(`${STORAGE_KEY}:connect:abc`) ?? '[]')).toEqual([expect.objectContaining({ conversationId: 'c1', messageId: 'm-live' })]);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    act(() => result.current.manager.dispose());
  });

  it('mở kênh lần đầu: nối lại lần chia sẻ còn hạn đã lưu; dừng do hết quyền vị trí thì báo', () => {
    window.localStorage.setItem(`${STORAGE_KEY}:connect:resume`, JSON.stringify([{ conversationId: 'c9', messageId: 'm9', liveUntil: new Date(Date.now() + 60_000).toISOString() }]));
    const api = channelApi();
    const { result } = renderHook(() => useChannelLocationBackend('connect:resume', api));
    expect(result.current.manager.isSharing('m9')).toBe(true);
    const onError = (geo.watchPosition.mock.calls.at(-1) as unknown as [unknown, (e: { code: number; message: string }) => void])[1];
    act(() => onError({ code: 1, message: 'denied' }));
    expect(result.current.manager.isSharing('m9')).toBe(false);
    expect(mockToast.info).toHaveBeenCalledWith(expect.stringContaining('không cho truy cập vị trí'));
  });

  it('thân gửi kèm tin giữ thời lượng trực tiếp; vắng thì là vị trí tĩnh', () => {
    expect(locationRequest({ lat: 1, lng: 2, accuracy: 5, label: 'A', liveMinutes: 60 })).toEqual({ lat: 1, lng: 2, accuracy: 5, label: 'A', liveMinutes: 60 });
    expect(locationRequest({ lat: 1, lng: 2 })).toEqual({ lat: 1, lng: 2, accuracy: null, label: null });
  });
});
