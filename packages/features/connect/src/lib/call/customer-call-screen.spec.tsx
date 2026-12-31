/** @jest-environment jsdom */
import type { CallAck, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CustomerCallApi } from './customer-call-api';

const mockHandlers = new Map<string, (raw: unknown) => void>();
/** Người trong phòng giả (đổi được giữa các bài thử). */
let mockPeople: unknown[] = [];
jest.mock('socket.io-client', () => ({
  io: () => ({
    on: (event: string, fn: (raw: unknown) => void) => mockHandlers.set(event, fn),
    disconnect: () => undefined,
  }),
}));
jest.mock('@enterprise-platform/feature-chat/call-room', () => ({
  prewarmLiveKit: () => undefined,
  createLiveKitCallRoom: () => ({
    connect: async () => undefined,
    disconnect: () => undefined,
    setMic: async () => undefined,
    setCamera: async () => undefined,
    setScreenShare: async () => false,
    switchDevice: async () => undefined,
    sendChat: async () => undefined,
    sendFile: async () => undefined,
    audioTracks: () => [],
    participants: () => mockPeople,
    activeSpeakers: () => [],
    micEnabled: true,
    cameraEnabled: false,
    screenEnabled: false,
  }),
}));

// Nạp sau khi đã giả lập (jest.mock được kéo lên đầu tệp).
const { CustomerCallProvider } = require('./customer-call') as typeof import('./customer-call');

const ME = 'cccccccc-0000-4000-8000-00000000000a';
const STAFF = 'aaaaaaaa-0000-4000-8000-000000000001';
const TOKEN: CallTokenResponse = { url: 'wss://lk', token: 't', roomName: 'r', identity: ME, isHost: false };
const call = (over: Partial<CallState> = {}): CallState => ({
  callId: 'call-1',
  connect: { conversationId: 'k1', customerId: ME, customerName: 'Khách', staffName: 'Chị Lan', callerType: 'staff', tenantCode: 'abc', businessName: 'ABC Logistics' },
  media: 'audio',
  initiatorId: STAFF,
  hostId: STAFF,
  mode: 'pair',
  status: 'ringing',
  participants: [
    { userId: STAFF, status: 'joined' },
    { userId: ME, status: 'invited' },
  ],
  maxParticipants: 2,
  startedAt: '2026-12-26T07:00:00.000Z',
  ...over,
});

function api(): CustomerCallApi {
  return {
    config: jest.fn(async () => ({ enabled: true, maxParticipants: 2 })),
    start: jest.fn(),
    accept: jest.fn(async () => ({ ok: true as const, call: call({ status: 'active', answeredAt: new Date().toISOString(), participants: [{ userId: STAFF, status: 'joined' }, { userId: ME, status: 'joined' }] }), token: TOKEN })),
    decline: jest.fn(async () => ({ ok: true as const })),
    end: jest.fn(async () => ({ ok: true as const })),
    heartbeat: jest.fn(async (): Promise<CallAck> => ({ ok: false, error: 'unavailable', message: '' })),
    token: jest.fn(async () => TOKEN),
    ringing: jest.fn(async () => []),
    endOnUnload: jest.fn(),
    add: jest.fn(async (): Promise<CallAck> => ({ ok: true, call: call({ status: 'active' }) })),
    candidates: jest.fn(async () => ({ enabled: true, maxParticipants: 8, staff: [{ type: 'staff' as const, id: 's2', name: 'Tuấn', subtitle: null, member: true }], customers: [] })),
    prefs: jest.fn(async () => ({ micOn: true, cameraOn: false, speakerOn: true, noiseSuppression: true, ringEnabled: true })),
  };
}

const STAFF_VIEW = { identity: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'Chị Lan', isLocal: false, speaking: false, micOn: true, cameraOn: false, screenOn: false };

describe('Màn cuộc gọi của khách theo mẫu màn 13', () => {
  beforeEach(() => {
    mockHandlers.clear();
    mockPeople = [{ ...STAFF_VIEW, audioPublished: true, audioReceived: true, audioHeard: true }];
  });

  it('cuộc 1-1: người bên kia đã vào phòng mà chưa có tiếng thật thì "Đang chờ tiếng…" (không đếm giờ); 10 giây chưa có micro thì "Chưa nghe được tiếng của Chị Lan" kèm đồng hồ', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
    try {
      mockPeople = [{ ...STAFF_VIEW, micOn: false, audioPublished: false, audioReceived: false, audioHeard: false }];
      render(<CustomerCallProvider me={ME} api={api()} />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10);
      });
      act(() => mockHandlers.get('call.incoming')?.({ data: { call: call(), ringTimeoutMs: 45_000, ringOn: 'all' } }));
      fireEvent.click(screen.getByRole('button', { name: /Nghe/ }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10);
      });
      expect(screen.getByText('Đang chờ tiếng')).toBeTruthy();
      expect(screen.queryByText(/^Đang gọi…/)).toBeNull();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_100);
      });
      expect(screen.getByText(/^Đang gọi… \d\d:\d\d$/)).toBeTruthy();
      expect(screen.getByText('Chưa nghe được tiếng của Chị Lan')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('chia sẻ màn hình: máy tính có nút "Màn hình"; người bên kia chia sẻ thì màn hình của họ lên khung chính', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: () => Promise.resolve() } });
    const screenTrack = { attach: jest.fn(), detach: jest.fn() };
    mockPeople = [{ ...STAFF_VIEW, audioPublished: true, audioReceived: true, audioHeard: true, screenOn: true, screenTrack }];
    render(<CustomerCallProvider me={ME} api={api()} />);
    await waitFor(() => expect(mockHandlers.has('call.incoming')).toBe(true));
    act(() => mockHandlers.get('call.incoming')?.({ data: { call: call(), ringTimeoutMs: 45_000, ringOn: 'all' } }));
    fireEvent.click(await screen.findByRole('button', { name: /Nghe/ }));
    expect(await screen.findByRole('button', { name: /Màn hình/ })).toBeTruthy();
    await waitFor(() => expect(screenTrack.attach).toHaveBeenCalled());
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  });

  it('cuộc gọi đến → Nghe → "Chị Lan – ABC Logistics", "Đang gọi… 00:00", dòng mã hoá, 4 nút, nút kết thúc, chân trang; Thêm người mời nhân viên', async () => {
    const a = api();
    render(<CustomerCallProvider me={ME} api={a} />);
    await waitFor(() => expect(mockHandlers.has('call.incoming')).toBe(true));
    act(() => mockHandlers.get('call.incoming')?.({ data: { call: call(), ringTimeoutMs: 45_000, ringOn: 'all' } }));
    expect(await screen.findByText('Cuộc gọi thoại đến')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Nghe/ }));
    expect(await screen.findByText('Chị Lan – ABC Logistics')).toBeTruthy();
    expect(screen.getByText(/^Đang gọi… \d\d:\d\d$/)).toBeTruthy();
    expect(screen.getByText('Cuộc gọi mã hoá · Mạng')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tắt tiếng/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Loa ngoài/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Video$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Kết thúc cuộc gọi' })).toBeTruthy();
    expect(screen.queryByText('Lịch sử gọi được lưu vào hồ sơ khách hàng ERP')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm người/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Thêm người vào cuộc gọi' });
    fireEvent.click(screen.getByRole('button', { name: /Tuấn/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mời (1)' }));
    await waitFor(() => expect(a.add).toHaveBeenCalledWith('call-1', { userIds: ['s2'], customerIds: [] }));
    await waitFor(() => expect(sheet.isConnected).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Tắt tiếng/ }));
    expect(await screen.findByRole('button', { name: /Bật tiếng/ })).toBeTruthy();
    // Menu Thiết bị dùng chung với cuộc gọi nội bộ: mở được, bấm ra ngoài thì đóng.
    fireEvent.click(screen.getByRole('button', { name: 'Thiết bị' }));
    expect(await screen.findByRole('dialog', { name: 'Thiết bị' })).toBeTruthy();
    expect(screen.getByText('Micro')).toBeTruthy();
    fireEvent.pointerDown(screen.getByText('Chị Lan – ABC Logistics'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thiết bị' })).toBeNull());
  });
});
