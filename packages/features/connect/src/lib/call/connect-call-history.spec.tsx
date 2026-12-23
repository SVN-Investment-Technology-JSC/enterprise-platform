/** @jest-environment jsdom */
import type { ConnectCallLogItem, ConnectCallLogPage } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { callLogDuration, callLogSummaryText, callLogText, ConnectCallHistory } from './connect-call-history';

const item = (over: Partial<ConnectCallLogItem> = {}): ConnectCallLogItem => ({
  id: 'l1',
  callId: 'c1',
  conversationId: 'k1',
  conversationTitle: null,
  direction: 'inbound',
  media: 'audio',
  group: false,
  outcome: 'answered',
  startedAt: '2026-12-26T07:00:00.000Z',
  answeredAt: '2026-12-26T07:00:05.000Z',
  endedAt: '2026-12-26T07:05:17.000Z',
  durationSeconds: 312,
  initiator: { type: 'customer', id: 'k', name: 'Chị Lan' },
  staff: [{ id: 's', name: 'Tuấn' }],
  customers: [{ id: 'k', name: 'Chị Lan' }],
  ...over,
});

describe('Lịch sử gọi trong hồ sơ khách', () => {
  it('chữ tổng và từng dòng', () => {
    expect(callLogSummaryText({ total: 12, answered: 10, missed: 2, totalSeconds: 3900 })).toBe('12 cuộc · 1 giờ 05 phút · 2 nhỡ');
    expect(callLogSummaryText({ total: 0, answered: 0, missed: 0, totalSeconds: 0 })).toBe('Chưa có cuộc gọi nào.');
    expect(callLogDuration(45)).toBe('45 giây');
    expect(callLogText(item())).toEqual({ title: 'Khách gọi đến · 5 phút 12 giây', detail: 'Cuộc gọi thoại · Tuấn', missed: false });
    expect(callLogText(item({ direction: 'outbound', outcome: 'missed', staff: [] }))).toMatchObject({ title: 'Cuộc gọi nhỡ · gọi khách', missed: true });
    expect(callLogText(item({ group: true, media: 'video', customers: [{ id: 'a', name: 'Chị Lan' }, { id: 'b', name: 'Anh Tú' }] })).detail).toBe('Cuộc gọi nhóm video · Tuấn · Khách: Chị Lan, Anh Tú');
  });

  it('theo khách: tải trang đầu, "Xem thêm" tải tiếp bằng `before`', async () => {
    const first: ConnectCallLogPage = { items: [item()], summary: { total: 2, answered: 1, missed: 1, totalSeconds: 312 }, nextBefore: 'l1' };
    const second: ConnectCallLogPage = { items: [item({ id: 'l2', outcome: 'missed', direction: 'outbound' })], summary: first.summary, nextBefore: null };
    const api = { callsOfCustomer: jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second), callsOfConversation: jest.fn() };
    render(<ConnectCallHistory customerId="k" api={api} pageSize={1} />);
    expect(await screen.findByText('2 cuộc · 5 phút 12 giây · 1 nhỡ')).toBeTruthy();
    expect(screen.getByText('Khách gọi đến · 5 phút 12 giây')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    expect(await screen.findByText('Cuộc gọi nhỡ · gọi khách')).toBeTruthy();
    expect(api.callsOfCustomer).toHaveBeenLastCalledWith('k', 'l1', 1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Xem thêm' })).toBeNull());
    expect(api.callsOfConversation).not.toHaveBeenCalled();
  });

  it('theo hội thoại (nhóm) và lỗi tải', async () => {
    const api = { callsOfCustomer: jest.fn(), callsOfConversation: jest.fn().mockRejectedValue(new Error('Không tìm thấy hội thoại.')) };
    render(<ConnectCallHistory conversationId="g1" api={api} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Không tìm thấy hội thoại.');
    expect(api.callsOfConversation).toHaveBeenCalledWith('g1', undefined, 10);
  });
});
