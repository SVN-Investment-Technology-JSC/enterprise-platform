/** @jest-environment jsdom */
import type { ConnectMessageView } from '@enterprise-platform/contracts-connect';
import { act, renderHook } from '@testing-library/react';
import { createBackend, partnerUrl, type ConnectBackend } from './connect-api';
import { useConnectLocation } from './connect-location';

const geo = { watchPosition: jest.fn(() => 1), clearWatch: jest.fn() };
Object.defineProperty(window.navigator, 'geolocation', { value: geo, configurable: true });
if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'uuid-1' }, configurable: true });

const ok = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response);

function sentMessage(live: boolean): ConnectMessageView {
  return {
    id: live ? 'm-live' : 'm-static', conversationId: 'c1', senderId: 'me', kind: 'text', body: 'Vị trí', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null,
    location: { lat: 1, lng: 2, accuracy: null, label: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), liveUntil: live ? new Date(Date.now() + 900_000).toISOString() : null, endedAt: null, live, distanceMeters: 0 },
    clientId: null, isEdited: false, isDeleted: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), senderType: 'customer', senderName: 'Tôi', seq: 1,
  } as ConnectMessageView;
}

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
});

describe('API vị trí trực tiếp của khung chat khách', () => {
  it('nhân viên và khách: cùng hậu tố chat nội bộ (cập nhật, dừng, hành trình), kênh mặc định theo phía', async () => {
    const calls: Array<[string, string]> = [];
    const fetcher = (url: string, init: RequestInit) => {
      calls.push([init.method ?? 'GET', url]);
      return ok({ live: true, points: [], location: null });
    };
    const staff = createBackend('staff', fetcher);
    const customer = createBackend('customer', fetcher, 'connect:abc');
    expect(staff.location?.key).toBe('connect-staff');
    expect(customer.location?.key).toBe('connect:abc');
    await staff.location?.update('c1', 'm1', { lat: 1, lng: 2, accuracy: 3 });
    await staff.location?.stop('c1', 'm1');
    await customer.location?.trail('c1', 'm1');
    expect(calls).toEqual([
      ['POST', '/api/platform/v1/connect/chat/conversations/c1/messages/m1/location'],
      ['POST', '/api/platform/v1/connect/chat/conversations/c1/messages/m1/location/stop'],
      ['GET', '/api/connect/v1/chat/conversations/c1/messages/m1/location/trail'],
    ]);
  });

  it('cầu nối tài khoản ERP: các đường vị trí đi qua partner/<mã-dn>/chat/... (nằm trong danh sách cho phép)', () => {
    expect(partnerUrl('cty-b', '/api/connect/v1/chat/conversations/c1/messages/m1/location')).toBe('/api/platform/v1/connect/partner/cty-b/chat/conversations/c1/messages/m1/location');
    expect(partnerUrl('cty-b', '/api/connect/v1/chat/conversations/c1/messages/m1/location/stop')).toBe('/api/platform/v1/connect/partner/cty-b/chat/conversations/c1/messages/m1/location/stop');
    expect(partnerUrl('cty-b', '/api/connect/v1/chat/conversations/c1/messages/m1/location/trail')).toBe('/api/platform/v1/connect/partner/cty-b/chat/conversations/c1/messages/m1/location/trail');
  });

  it('gửi vị trí trực tiếp: thân có liveMinutes, thiết bị này bắt đầu theo dõi; vị trí tĩnh không theo dõi', async () => {
    const send = jest.fn((_id: string, request: { location?: { liveMinutes?: number } }) => Promise.resolve({ message: sentMessage(Boolean(request.location?.liveMinutes)) }));
    const backend = { ...createBackend('customer', () => ok({}), 'partner:cty-b'), send } as unknown as ConnectBackend;
    const { result } = renderHook(() => useConnectLocation(backend));
    expect(result.current.allowLive).toBe(true);
    await act(async () => {
      await result.current.send('c1', { lat: 1, lng: 2, liveMinutes: 15 });
    });
    expect(send).toHaveBeenLastCalledWith('c1', expect.objectContaining({ body: '', location: { lat: 1, lng: 2, accuracy: null, label: null, liveMinutes: 15 } }));
    expect(result.current.backend.manager.isSharing('m-live')).toBe(true);
    expect(window.localStorage.getItem('ep-chat-live-locations:partner:cty-b')).toContain('m-live');
    await act(async () => {
      await result.current.send('c1', { lat: 1, lng: 2 });
    });
    expect(result.current.backend.manager.isSharing('m-static')).toBe(false);
    act(() => result.current.backend.manager.dispose());
  });

  it('backend không có API vị trí (bản giả cũ): không cho chia sẻ trực tiếp', () => {
    const fake = { kind: 'staff', send: jest.fn() } as unknown as ConnectBackend;
    const { result } = renderHook(() => useConnectLocation(fake));
    expect(result.current.allowLive).toBe(false);
  });
});
