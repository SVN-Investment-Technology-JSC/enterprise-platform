/** @jest-environment jsdom */
import type { CallState } from '@enterprise-platform/contracts-realtime';
// shared-ui nạp bằng require ở đầu tệp, kiểu nhập tĩnh: `require`/`import(...)` trong thân hàm thì Nx coi là nạp lười và chặn mọi import tĩnh của gói.
import type * as SharedUiModule from '@enterprise-platform/shared-ui';
import { act, render, screen, waitFor } from '@testing-library/react';

const mockSocket = jest.fn();
jest.mock('socket.io-client', () => ({
  io: (...args: unknown[]) => {
    mockSocket(...args);
    return { on: () => undefined, disconnect: () => undefined };
  },
}));
jest.mock('@enterprise-platform/feature-chat/call-room', () => ({
  prewarmLiveKit: () => undefined,
  createLiveKitCallRoom: () => ({ connect: async () => undefined, disconnect: () => undefined, setMic: async () => undefined, setCamera: async () => undefined, audioTracks: () => [], participants: () => [], activeSpeakers: () => [] }),
}));

// Nạp sau khi đã giả lập (jest.mock được kéo lên đầu tệp).
const { publishRealtimeEvent, publishRealtimeStatus } = require('@enterprise-platform/shared-ui') as typeof SharedUiModule;
const { PartnerCallHost, partnerCallEvents, readPartnerCallSignal, usePartnerCallStarter } = require('./partner-call') as typeof import('./partner-call');
const { partnerCallApi } = require('./customer-call-api') as typeof import('./customer-call-api');
const { resetPartnerCacheForTest } = require('../partner-api') as typeof import('../partner-api');

const ME_AT_B = 'cccccccc-0000-4000-8000-00000000000b';
const OTHER = 'cccccccc-0000-4000-8000-00000000000f';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const STAFF_B = 'aaaaaaaa-0000-4000-8000-000000000001';

const call = (over: Partial<CallState> = {}): CallState => ({
  callId: 'call-1',
  connect: { conversationId: 'k1', customerId: ME_AT_B, customerName: 'Hồ Thọ', staffName: 'Chị Lan', callerType: 'staff', tenantCode: 'cty-b', businessName: 'Công ty B' },
  media: 'audio',
  initiatorId: STAFF_B,
  hostId: STAFF_B,
  mode: 'pair',
  status: 'ringing',
  participants: [
    { userId: STAFF_B, status: 'joined' },
    { userId: ME_AT_B, status: 'invited' },
  ],
  maxParticipants: 2,
  startedAt: '2026-12-29T07:00:00.000Z',
  ...over,
});
const envelope = (userId: string, type: string, data: unknown) => ({ id: 'e', event: 'connect.partner.call', version: 1, tenantId: B, userId, sequence: 1, occurredAt: '2026-12-29T07:00:00.000Z', data: { type, data } });

type Route = (url: string, method: string, body: unknown) => unknown;
function mockFetch(route: Route) {
  const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method, body, headers: new Headers(init?.headers) });
    const payload = route(url, method, body);
    const status = payload === undefined ? 404 : 200;
    const response = { ok: status < 400, status, json: async () => payload ?? {}, clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  resetPartnerCacheForTest();
  document.cookie = 'ep_csrf=csrf-erp; path=/';
  mockSocket.mockClear();
});

describe('Cuộc gọi phía khách trong ERP (tài khoản ERP là khách của doanh nghiệp khác)', () => {
  it('đọc bao thư connect.partner.call: chỉ của đúng mã khách mình; call.* gốc hay khách khác thì bỏ', () => {
    expect(readPartnerCallSignal(envelope(ME_AT_B, 'call.incoming', { call: call(), ringTimeoutMs: 45_000, ringOn: 'all' }) as never, ME_AT_B)).toMatchObject({ kind: 'incoming' });
    expect(readPartnerCallSignal(envelope(ME_AT_B.toUpperCase(), 'call.state', call()) as never, ME_AT_B)).toMatchObject({ kind: 'state', call: { callId: 'call-1' } });
    expect(readPartnerCallSignal(envelope(OTHER, 'call.incoming', { call: call() }) as never, ME_AT_B)).toBeNull();
    expect(readPartnerCallSignal({ ...envelope(ME_AT_B, 'call.incoming', { call: call() }), event: 'call.incoming' } as never, ME_AT_B)).toBeNull();
    expect(readPartnerCallSignal(envelope(ME_AT_B, 'call.state', { nope: 1 }) as never, ME_AT_B)).toBeNull();
  });

  it('nguồn sự kiện: lọc theo khách, gỡ được', () => {
    let listener: ((event: never) => void) | undefined;
    const off = jest.fn();
    const subscribe = jest.fn((fn: (event: never) => void) => ((listener = fn), off));
    const incoming = jest.fn();
    const state = jest.fn();
    const stop = partnerCallEvents(ME_AT_B, subscribe as never)({ incoming, state });
    listener?.(envelope(OTHER, 'call.state', call()) as never);
    listener?.(envelope(ME_AT_B, 'call.state', call()) as never);
    expect(state).toHaveBeenCalledTimes(1);
    expect(incoming).not.toHaveBeenCalled();
    stop();
    expect(off).toHaveBeenCalled();
  });

  it('socket ERP chung nối lại (rớt rồi có lại): báo reconnected đúng một lần mỗi lần nối lại; lần báo "đang nối" đầu tiên không tính; gỡ được', () => {
    let status: ((connected: boolean) => void) | undefined;
    const offStatus = jest.fn();
    const subscribeStatus = jest.fn((fn: (connected: boolean) => void) => ((status = fn), offStatus));
    const reconnected = jest.fn();
    const stop = partnerCallEvents(ME_AT_B, (() => () => undefined) as never, subscribeStatus as never)({ incoming: jest.fn(), state: jest.fn(), reconnected });
    status?.(true);
    expect(reconnected).not.toHaveBeenCalled();
    status?.(false);
    status?.(true);
    status?.(true);
    expect(reconnected).toHaveBeenCalledTimes(1);
    status?.(false);
    status?.(true);
    expect(reconnected).toHaveBeenCalledTimes(2);
    stop();
    expect(offStatus).toHaveBeenCalled();
  });

  it('khung đối tác: socket ERP nối lại giữa cuộc gọi thì gửi nhịp tim ngay (resync) qua đường connect-partner', async () => {
    const { CustomerCallController } = require('./customer-call-controller') as typeof import('./customer-call-controller');
    const resync = jest.spyOn(CustomerCallController.prototype, 'resync').mockResolvedValue(undefined);
    const pickup = jest.spyOn(CustomerCallController.prototype, 'pickup').mockResolvedValue(undefined);
    const { CustomerCallProvider } = require('./customer-call') as typeof import('./customer-call');
    const api = { ...partnerCallApi('cty-b'), config: async () => ({ enabled: true, maxParticipants: 2 }), ringing: async () => [], prefs: undefined };
    render(<CustomerCallProvider me={ME_AT_B} api={api} events={partnerCallEvents(ME_AT_B)} registerSlot={false} />);
    await waitFor(() => expect(pickup).toHaveBeenCalled());
    resync.mockClear();
    act(() => publishRealtimeStatus(false));
    act(() => publishRealtimeStatus(true));
    expect(resync).toHaveBeenCalledTimes(1);
    resync.mockRestore();
    pickup.mockRestore();
  });

  it('REST: realtime-api connect-partner/<mã-dn>/calls bằng phiên ERP (x-csrf-token); người mời thêm, thiết bị mặc định qua cầu nối api', async () => {
    const calls = mockFetch((url) => (url.endsWith('/ringing') ? { items: [{ call: call(), ringTimeoutMs: 45_000, ringOn: 'all' }] } : url.includes('call-candidates') ? { enabled: true, maxParticipants: 4, staff: [], customers: [] } : { ok: true }));
    const api = partnerCallApi('cty-b');
    await api.start('k1', 'video');
    expect(calls[0]).toMatchObject({ url: '/api/realtime/v1/connect-partner/cty-b/calls', method: 'POST', body: { conversationId: 'k1', media: 'video' } });
    expect(calls[0].headers.get('x-csrf-token')).toBe('csrf-erp');
    await api.accept('call 1');
    expect(calls[1].url).toBe('/api/realtime/v1/connect-partner/cty-b/calls/call%201/accept');
    expect((await api.ringing()).map((item) => item.call.callId)).toEqual(['call-1']);
    expect((await api.candidates?.('k1'))?.maxParticipants).toBe(4);
    expect(calls.at(-1)?.url).toBe('/api/platform/v1/connect/partner/cty-b/chat/conversations/k1/call-candidates');
    await api.prefs?.();
    expect(calls.at(-1)?.url).toBe('/api/platform/v1/connect/partner/cty-b/me/call-prefs');
    expect(calls.some((c) => c.url.startsWith('/api/connect/v1/'))).toBe(false);
  });

  it('gắn ở trang ERP: mỗi doanh nghiệp một bộ cuộc gọi, không mở socket khách; chuông chỉ theo bản bọc của đúng khách; có nút gọi khi doanh nghiệp bật gọi', async () => {
    mockFetch((url) => {
      if (url.endsWith('/partner/tenants')) return { tenants: [{ tenantCode: 'cty-b', tenantName: 'Công ty B', logoUrl: null, unread: 0, customerId: ME_AT_B }] };
      if (url.endsWith('/connect-partner/cty-b/calls/config')) return { enabled: true, maxParticipants: 2 };
      if (url.endsWith('/connect-partner/cty-b/calls/ringing')) return { items: [] };
      if (url.endsWith('/me/call-prefs')) return { micOn: true, speakerOn: true };
      return undefined;
    });
    let starter: ReturnType<typeof usePartnerCallStarter>;
    function Probe() {
      starter = usePartnerCallStarter('cty-b');
      return null;
    }
    render(
      <>
        <PartnerCallHost />
        <Probe />
      </>,
    );
    await waitFor(() => expect(starter).toBeDefined());
    expect(mockSocket).not.toHaveBeenCalled();
    // Khách khác (không phải mình) hay bản gốc `call.incoming`: không đổ chuông.
    act(() => publishRealtimeEvent(envelope(OTHER, 'call.incoming', { call: call({ participants: [{ userId: STAFF_B, status: 'joined' }, { userId: OTHER, status: 'invited' }] }), ringTimeoutMs: 45_000, ringOn: 'all' }) as never));
    act(() => publishRealtimeEvent({ ...envelope(ME_AT_B, 'x', null), event: 'call.incoming', data: { call: call(), ringTimeoutMs: 45_000, ringOn: 'all' } } as never));
    expect(screen.queryByText('Cuộc gọi thoại đến')).toBeNull();
    act(() => publishRealtimeEvent(envelope(ME_AT_B, 'call.incoming', { call: call(), ringTimeoutMs: 45_000, ringOn: 'all' }) as never));
    expect(await screen.findByText('Cuộc gọi thoại đến')).toBeTruthy();
    // Nhận ở máy khác (tab, app, trợ lý): máy này tắt chuông.
    act(() => publishRealtimeEvent(envelope(ME_AT_B, 'call.state', call({ status: 'active', participants: [{ userId: STAFF_B, status: 'joined' }, { userId: ME_AT_B, status: 'joined' }] })) as never));
    await waitFor(() => expect(screen.queryByText('Cuộc gọi thoại đến')).toBeNull());
  });
});
