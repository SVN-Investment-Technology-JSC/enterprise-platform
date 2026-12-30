/** @jest-environment jsdom */
import type { ConnectPresenceItem } from '@enterprise-platform/contracts-connect';
import { publishRealtimeEvent, publishRealtimeStatus } from '@enterprise-platform/shared-ui';
import { act, render, screen, waitFor } from '@testing-library/react';
import { pushCustomerApiBridge } from './connect-api';
import { applyConnectPresenceSignal, PresenceBadge, presenceOf, presenceText, resetConnectPresenceForTest, useConnectPresence } from './connect-presence';

const C1 = 'c1000000-0000-4000-8000-000000000001';
const C2 = 'c2000000-0000-4000-8000-000000000002';
const K1 = 'a1000000-0000-4000-8000-000000000001';
const K2 = 'a2000000-0000-4000-8000-000000000002';
const S1 = 'e1000000-0000-4000-8000-000000000001';

function mockFetch(items: (url: string) => ConnectPresenceItem[]) {
  const calls: string[] = [];
  globalThis.fetch = jest.fn(async (url: string) => {
    calls.push(url);
    const response = { ok: true, status: 200, json: async () => ({ items: items(url) }), clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

function Probe({ kind, ids, label, partner }: { kind: 'staff' | 'customer'; ids: string[]; label: string; partner?: string }) {
  const map = useConnectPresence(kind, ids, partner);
  const view = presenceOf(map.get(ids[0]));
  return <span data-testid={label}>{presenceText(view, new Date('2026-12-29T08:00:00.000Z')) ?? '-'}</span>;
}

afterEach(() => {
  act(() => resetConnectPresenceForTest());
  document.cookie = 'ep_csrf=; path=/';
});

describe('Trạng thái trực tuyến trong chat với khách (web)', () => {
  it('nhân viên: các nơi đăng ký cùng lúc gom thành MỘT lần hỏi; hiện "Đang trực tuyến" / "Hoạt động … trước"; không có mục thì không hiện gì', async () => {
    const calls = mockFetch(() => [
      { conversationId: C1, participantType: 'customer', participantId: K1, online: true, lastSeenAt: null },
      { conversationId: C2, participantType: 'customer', participantId: K2, online: false, lastSeenAt: '2026-12-29T07:55:00.000Z' },
    ]);
    render(
      <>
        <Probe kind="staff" ids={[C1]} label="a" />
        <Probe kind="staff" ids={[C2]} label="b" />
        <Probe kind="staff" ids={['c3000000-0000-4000-8000-000000000003']} label="c" />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('Đang trực tuyến'));
    expect(screen.getByTestId('b').textContent).toBe('Hoạt động 5 phút trước');
    expect(screen.getByTestId('c').textContent).toBe('-');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^\/api\/platform\/v1\/connect\/chat\/presence\?conversationIds=/);
    expect(calls[0]).toContain(C1);
    expect(calls[0]).toContain(C2);
  });

  it('mã mới đăng ký chỉ hỏi phần mới (không hỏi lại cả danh sách); socket sống thì không hỏi lại mỗi 60 giây, socket rớt thì có', async () => {
    jest.useFakeTimers();
    try {
      const calls = mockFetch((url) => (url.includes(C1) ? [{ conversationId: C1, participantType: 'customer', participantId: K1, online: true, lastSeenAt: null }] : []));
      act(() => publishRealtimeStatus(true));
      const view = render(<Probe kind="staff" ids={[C1]} label="a" />);
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      expect(calls).toHaveLength(1);
      view.rerender(<><Probe kind="staff" ids={[C1]} label="a" /><Probe kind="staff" ids={[C2]} label="b" /></>);
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      expect(calls).toHaveLength(2);
      expect(calls[1]).toContain(C2);
      expect(calls[1]).not.toContain(C1);
      expect(screen.getByTestId('a').textContent).toBe('Đang trực tuyến');
      await act(async () => {
        jest.advanceTimersByTime(180_000);
      });
      expect(calls).toHaveLength(2);
      act(() => publishRealtimeStatus(false));
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(calls).toHaveLength(3);
    } finally {
      act(() => publishRealtimeStatus(false));
      jest.useRealTimers();
    }
  });

  it('nhân viên nhận tín hiệu connect.presence.changed: cập nhật ngay mọi hội thoại của khách đó', async () => {
    mockFetch(() => [{ conversationId: C1, participantType: 'customer', participantId: K1, online: true, lastSeenAt: null }]);
    render(<Probe kind="staff" ids={[C1]} label="a" />);
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('Đang trực tuyến'));
    act(() => {
      publishRealtimeEvent({ id: 'e', event: 'connect.presence.changed', version: 1, tenantId: 't', userId: S1, sequence: 1, occurredAt: '2026-12-29T07:58:00.000Z', data: { participantType: 'customer', participantId: K1, online: false, lastSeenAt: '2026-12-29T07:58:00.000Z' } } as never);
    });
    expect(screen.getByTestId('a').textContent).toBe('Hoạt động 2 phút trước');
  });

  it('khách ở cổng: hỏi đường khách; khách mở trong ERP (cầu nối hoặc dòng của doanh nghiệp khác): hỏi qua partner/<mã-dn>/chat/presence', async () => {
    const calls = mockFetch(() => [{ conversationId: C1, participantType: 'staff', participantId: S1, online: true, lastSeenAt: null }]);
    const { unmount } = render(<Probe kind="customer" ids={[C1]} label="a" />);
    await waitFor(() => expect(screen.getByTestId('a').textContent).toBe('Đang trực tuyến'));
    expect(calls[0]).toMatch(/^\/api\/connect\/v1\/chat\/presence\?conversationIds=/);
    unmount();
    const close = pushCustomerApiBridge('cty-b');
    const bridged = render(<Probe kind="customer" ids={[C2]} label="b" />);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatch(/^\/api\/platform\/v1\/connect\/partner\/cty-b\/chat\/presence\?conversationIds=/);
    bridged.unmount();
    close();
    render(<Probe kind="customer" ids={[C1]} label="c" partner="cty-c" />);
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatch(/^\/api\/platform\/v1\/connect\/partner\/cty-c\/chat\/presence\?/);
  });

  it('hàm thuần: tín hiệu, chọn người, chữ, chấm', () => {
    const items = new Map([[C1, [{ conversationId: C1, participantType: 'customer' as const, participantId: K1, online: false, lastSeenAt: '2026-12-29T06:00:00.000Z' }]]]);
    expect(applyConnectPresenceSignal(items, { participantType: 'customer', participantId: K2, online: true, lastSeenAt: null })).toBe(items);
    expect(applyConnectPresenceSignal(items, { participantType: 'customer', participantId: K1.toUpperCase(), online: true, lastSeenAt: null }).get(C1)?.[0]).toMatchObject({ online: true, lastSeenAt: null });
    const two = [
      { conversationId: C1, participantType: 'staff' as const, participantId: S1, online: false, lastSeenAt: '2026-12-29T06:00:00.000Z' },
      { conversationId: C1, participantType: 'staff' as const, participantId: K2, online: false, lastSeenAt: '2026-12-29T07:00:00.000Z' },
    ];
    expect(presenceOf(two)).toEqual({ online: false, lastSeenAt: '2026-12-29T07:00:00.000Z' });
    expect(presenceOf(two, S1)).toEqual({ online: false, lastSeenAt: '2026-12-29T06:00:00.000Z' });
    expect(presenceOf(undefined)).toBeNull();
    expect(presenceText(null)).toBeNull();
    expect(presenceText({ online: false, lastSeenAt: null })).toBeNull();
    // Quá 30 ngày: không hiện "Ngoại tuyến" thay dòng phụ cũ.
    expect(presenceText({ online: false, lastSeenAt: '2026-10-01T00:00:00.000Z' }, new Date('2026-12-29T00:00:00.000Z'))).toBeNull();
    const { container, rerender } = render(<PresenceBadge view={null}><i>x</i></PresenceBadge>);
    expect(container.querySelector('[data-presence]')).toBeNull();
    rerender(<PresenceBadge view={{ online: true, lastSeenAt: null }}><i>x</i></PresenceBadge>);
    expect(container.querySelector('[data-presence="online"] [aria-label="Đang trực tuyến"]')).not.toBeNull();
  });
});
