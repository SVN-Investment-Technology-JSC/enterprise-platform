/** @jest-environment jsdom */
import type { ChatLocationMeta, ChatMessageView } from '@enterprise-platform/contracts-chat';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LocationCard } from './location-card';
import { resetMapProviderForTest } from './map-provider';

jest.mock('./location.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
const mockStop = jest.fn();
const mockTrail = jest.fn();
jest.mock('../chat-api', () => ({
  chatApi: {
    stopLocation: (...args: unknown[]) => mockStop(...args),
    locationTrail: (...args: unknown[]) => mockTrail(...args),
  },
}));
const mockManager = { isSharing: jest.fn(), stop: jest.fn(), subscribe: jest.fn(() => () => undefined) };
jest.mock('./live-location', () => ({ liveLocation: () => mockManager, useIsSharing: () => mockManager.isSharing() }));
jest.mock('@enterprise-platform/shared-ui', () => ({ useRealtimeEvent: jest.fn() }));

const location = (over: Partial<ChatLocationMeta> = {}): ChatLocationMeta => ({
  lat: 21.0285,
  lng: 105.8542,
  accuracy: 12,
  label: 'Văn phòng Hà Nội',
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  liveUntil: null,
  endedAt: null,
  live: false,
  distanceMeters: 0,
  ...over,
});

const message = (loc: ChatLocationMeta): ChatMessageView => ({
  id: 'm1',
  conversationId: 'c1',
  senderId: 'u1',
  kind: 'text',
  body: 'Vị trí: Văn phòng Hà Nội\nhttps://www.google.com/maps?q=21.028500,105.854200',
  mentions: [],
  replyTo: null,
  attachments: [],
  reactions: [],
  systemEvent: null,
  location: loc,
  clientId: null,
  isEdited: false,
  isDeleted: false,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

beforeEach(() => {
  jest.clearAllMocks();
  resetMapProviderForTest();
  mockManager.isSharing.mockReturnValue(false);
  mockTrail.mockResolvedValue({ points: [], location: location() });
});
afterEach(cleanup);

describe('LocationCard: thẻ vị trí trong tin', () => {
  it('vị trí tĩnh của người khác: bản đồ, mô tả, toạ độ, Mở bản đồ + Chỉ đường; không có Hành trình / Dừng', async () => {
    render(<LocationCard message={message(location())} mine={false} />);
    expect(screen.getByText('Văn phòng Hà Nội')).toBeTruthy();
    expect(screen.getByText('Vị trí đã gửi')).toBeTruthy();
    expect(screen.getByText(/21\.02850, 105\.85420 · sai số 12 m/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Mở bản đồ/ }).getAttribute('href')).toBe('https://www.google.com/maps?q=21.028500,105.854200');
    expect(screen.getByRole('link', { name: /Chỉ đường/ }).getAttribute('href')).toContain('destination=21.028500,105.854200');
    expect(screen.queryByRole('button', { name: /Hành trình/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Dừng chia sẻ/ })).toBeNull();
    // Máy chủ chưa cấu hình Google (mapConfig lỗi/không có) thì tự vẽ ô OpenStreetMap.
    await waitFor(() => expect(document.querySelector('img')?.getAttribute('src')).toContain('https://basemaps.cartocdn.com/rastertiles/voyager/'));
  });

  it('tin của mình: không có "Chỉ đường" tới chính mình', () => {
    render(<LocationCard message={message(location())} mine />);
    expect(screen.queryByRole('link', { name: /Chỉ đường/ })).toBeNull();
  });

  it('chia sẻ trực tiếp: trạng thái còn bao lâu, quãng đường đã đi, nút Hành trình', () => {
    const live = location({ label: null, liveUntil: new Date(Date.now() + 42 * 60_000).toISOString(), live: true, distanceMeters: 2400 });
    render(<LocationCard message={message(live)} mine={false} />);
    expect(screen.getByText('Vị trí trực tiếp')).toBeTruthy();
    expect(screen.getByText(/Đang chia sẻ trực tiếp, còn (41|42) phút/)).toBeTruthy();
    expect(screen.getByText(/đã đi 2,4 km/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Hành trình/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Dừng chia sẻ/ })).toBeNull();
  });

  it('người gửi thấy nút Dừng chia sẻ khi đang live: máy này đang gửi thì dừng cả theo dõi', async () => {
    mockManager.isSharing.mockReturnValue(true);
    mockManager.stop.mockResolvedValue(undefined);
    const live = location({ liveUntil: new Date(Date.now() + 3_600_000).toISOString(), live: true });
    render(<LocationCard message={message(live)} mine />);
    fireEvent.click(screen.getByRole('button', { name: /Dừng chia sẻ/ }));
    await waitFor(() => expect(mockManager.stop).toHaveBeenCalledWith('m1'));
    expect(mockStop).not.toHaveBeenCalled();
  });

  it('mở ở thiết bị khác (không phải nơi đang gửi): chỉ báo máy chủ dừng', async () => {
    mockManager.isSharing.mockReturnValue(false);
    mockStop.mockResolvedValue({});
    const live = location({ liveUntil: new Date(Date.now() + 3_600_000).toISOString(), live: true });
    render(<LocationCard message={message(live)} mine />);
    fireEvent.click(screen.getByRole('button', { name: /Dừng chia sẻ/ }));
    await waitFor(() => expect(mockStop).toHaveBeenCalledWith('c1', 'm1'));
    expect(mockManager.stop).not.toHaveBeenCalled();
  });

  it('đã dừng / hết hạn: không còn nút Dừng; vẫn xem được Hành trình', () => {
    const ended = location({ liveUntil: new Date(Date.now() + 3_600_000).toISOString(), endedAt: new Date().toISOString(), live: false });
    render(<LocationCard message={message(ended)} mine />);
    expect(screen.getByText('Đã dừng chia sẻ trực tiếp')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Dừng chia sẻ/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Hành trình/ })).toBeTruthy();
  });

  it('Hành trình: mở hộp, tải các điểm, hiện quãng đường và số điểm; Esc đóng', async () => {
    const live = location({ liveUntil: new Date(Date.now() + 3_600_000).toISOString(), live: true, distanceMeters: 1500 });
    mockTrail.mockResolvedValue({
      points: [
        { lat: 21.0285, lng: 105.8542, at: new Date(Date.now() - 600_000).toISOString() },
        { lat: 21.0295, lng: 105.8552, at: new Date().toISOString() },
      ],
      location: live,
    });
    render(<LocationCard message={message(live)} mine={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Hành trình/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Hành trình' });
    await waitFor(() => expect(mockTrail).toHaveBeenCalledWith('c1', 'm1'));
    await waitFor(() => expect(dialog.textContent).toContain('1,5 km'));
    expect(dialog.querySelector('polyline')).not.toBeNull();
    expect(dialog.textContent).toContain('Số điểm');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Hành trình' })).toBeNull();
  });

  it('Hành trình: lỗi tải thì báo trong hộp', async () => {
    mockTrail.mockRejectedValue(new Error('Không có quyền'));
    render(<LocationCard message={message(location({ liveUntil: new Date(Date.now() + 60_000).toISOString(), live: true }))} mine={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Hành trình/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('Không có quyền');
  });
});
