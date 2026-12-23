/** @jest-environment jsdom */
import type { CallAck, CallState, CallTokenResponse } from '@enterprise-platform/contracts-realtime';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CustomerCallApi } from './customer-call-api';

const mockHandlers = new Map<string, (raw: unknown) => void>();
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
    participants: () => [],
    activeSpeakers: () => [],
    micEnabled: true,
    cameraEnabled: false,
    screenEnabled: false,
  }),
}));

// Nạp sau khi đã giả lập (jest.mock được kéo lên đầu tệp).
// eslint-disable-next-line @typescript-eslint/no-require-imports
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

function api(): jest.Mocked<CustomerCallApi> {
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

describe('Màn cuộc gọi của khách theo mẫu màn 13', () => {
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
    expect(screen.getByText('Lịch sử gọi được lưu vào hồ sơ khách hàng ERP')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm người/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Thêm người vào cuộc gọi' });
    fireEvent.click(screen.getByRole('button', { name: /Tuấn/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mời (1)' }));
    await waitFor(() => expect(a.add).toHaveBeenCalledWith('call-1', { userIds: ['s2'], customerIds: [] }));
    await waitFor(() => expect(sheet.isConnected).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Tắt tiếng/ }));
    expect(await screen.findByRole('button', { name: /Bật tiếng/ })).toBeTruthy();
  });
});
