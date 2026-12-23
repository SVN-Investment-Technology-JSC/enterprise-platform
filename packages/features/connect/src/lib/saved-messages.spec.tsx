/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MessageActionsApi } from './message-actions-api';
import { ConnectMessageSearchResults, highlightExcerpt, registerConnectSearchSection } from './message-search';
import { messageExcerpt, SavedMessagesList } from './saved-messages';

jest.mock('./connect-api', () => ({ connectJson: jest.fn(() => Promise.reject(new Error('không gọi mạng trong kiểm thử'))) }));

const message = (over: Record<string, unknown> = {}) => ({
  id: 'm1', conversationId: 'c1', senderId: 'staff-1', senderType: 'staff', senderName: 'Chị Lan', kind: 'text', body: 'Đơn SO-1042 đã xuất kho', mentions: [], replyTo: null, attachments: [], reactions: [],
  systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '2026-12-23T10:42:00Z', updatedAt: '', seq: 1, saved: true, ...over,
}) as never;

function api(over: Partial<Record<keyof MessageActionsApi, jest.Mock>> = {}): MessageActionsApi {
  return {
    kind: 'customer',
    save: jest.fn(() => Promise.resolve({ messageId: 'm1', saved: false, savedAt: null })),
    saved: jest.fn(),
    hide: jest.fn(),
    markUnread: jest.fn(),
    search: jest.fn(),
    settings: jest.fn(),
    ...over,
  } as unknown as MessageActionsApi;
}

describe('Tin nhắn đã lưu', () => {
  it('liệt kê hội thoại, người gửi, nội dung; "Xem trong cuộc trò chuyện" mở đúng tin; "Bỏ lưu" gỡ khỏi danh sách; có trang sau', async () => {
    const saved = jest.fn()
      .mockResolvedValueOnce({ items: [{ message: message(), conversation: { id: 'c1', kind: 'direct', title: 'ABC Logistics' }, savedAt: '2026-12-23T11:00:00Z' }], hasMore: true, nextBefore: 'm1' })
      .mockResolvedValueOnce({ items: [{ message: message({ id: 'm2', senderId: 'cus-1', body: '', attachments: [{ id: 'a', fileName: 'HoaDon_2210.pdf', contentType: 'application/pdf', sizeBytes: 1, isImage: false }] }), conversation: { id: 'c2', kind: 'group', title: 'Kế toán – Công nợ' }, savedAt: '' }], hasMore: false, nextBefore: null });
    const a = api({ saved });
    const onOpen = jest.fn();
    render(<SavedMessagesList kind="customer" meId="cus-1" onOpen={onOpen} api={a} />);
    expect(await screen.findByText('ABC Logistics')).toBeTruthy();
    expect(screen.getByText('Đơn SO-1042 đã xuất kho')).toBeTruthy();
    expect(screen.getByText(/Chị Lan/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    expect(await screen.findByText('📎 HoaDon_2210.pdf')).toBeTruthy();
    expect(saved).toHaveBeenLastCalledWith({ conversationId: undefined, before: 'm1' });
    // Tin của chính mình ghi "Bạn".
    expect(screen.getByText(/· Bạn ·/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Xem trong cuộc trò chuyện' })[0]);
    expect(onOpen).toHaveBeenCalledWith('c1', 'm1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Bỏ lưu' })[0]);
    await waitFor(() => expect(a.save).toHaveBeenCalledWith('m1', false));
    await waitFor(() => expect(screen.queryByText('ABC Logistics')).toBeNull());
  });

  it('mở từ một hội thoại: lọc sẵn "Cuộc này", đổi sang "Tất cả"; rỗng thì hướng dẫn nhấn giữ để lưu', async () => {
    const saved = jest.fn().mockResolvedValue({ items: [], hasMore: false, nextBefore: null });
    render(<SavedMessagesList kind="staff" meId="staff-1" conversationId="c9" conversationTitle="Anh Nam" onOpen={jest.fn()} api={api({ saved })} />);
    expect(await screen.findByText('Chưa có tin nhắn đã lưu.')).toBeTruthy();
    expect(saved).toHaveBeenCalledWith({ conversationId: 'c9', before: undefined });
    fireEvent.click(screen.getByRole('tab', { name: 'Tất cả' }));
    await waitFor(() => expect(saved).toHaveBeenLastCalledWith({ conversationId: undefined, before: undefined }));
  });

  it('chữ ngắn của tin: thu hồi, thẻ nghiệp vụ, nhãn dán, tệp', () => {
    expect(messageExcerpt({ body: 'x', attachments: [], kind: 'text', isDeleted: true } as never)).toBe('Tin nhắn đã bị thu hồi');
    expect(messageExcerpt({ body: '', attachments: [], kind: 'erp_card', isDeleted: false, erpCard: { code: 'SO-1042', title: 'Đơn hàng' } } as never)).toBe('SO-1042 Đơn hàng');
    expect(messageExcerpt({ body: '[Nhãn dán]', attachments: [], kind: 'text', sticker: 'noto-1f600', isDeleted: false } as never)).toBe('[Nhãn dán]');
    expect(messageExcerpt({ body: '', attachments: [{}, {}], kind: 'text', isDeleted: false } as never)).toBe('📎 2 tệp đính kèm');
  });
});

describe('Ô tìm "Tìm kiếm hội thoại, đơn hàng..." (mẫu màn 3): tìm nội dung tin trên mọi hội thoại', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('gõ từ 2 ký tự, chờ 0,3 giây rồi tìm; bấm kết quả mở đúng tin; mục đăng ký thêm (đơn hàng) hiện trước', async () => {
    const search = jest.fn().mockResolvedValue({ hits: [{ message: message(), conversation: { id: 'c1', kind: 'direct', title: 'ABC Logistics' } }], hasMore: false, nextBefore: null });
    const orderOpen = jest.fn();
    const off = registerConnectSearchSection({ key: 'orders', title: 'Đơn hàng', search: async (q) => [{ id: 'o1', title: `SO-1042 (${q})`, subtitle: 'Đang giao', onOpen: orderOpen }] });
    const onOpen = jest.fn();
    const { rerender } = render(<ConnectMessageSearchResults query="x" meId="cus-1" onOpen={onOpen} api={api({ search })} />);
    expect(screen.queryByText('Tin nhắn')).toBeNull();
    rerender(<ConnectMessageSearchResults query="xuat kho" meId="cus-1" onOpen={onOpen} api={api({ search })} />);
    expect(search).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(350);
    });
    expect(search).toHaveBeenCalledWith('xuat kho');
    expect(await screen.findByText('ABC Logistics')).toBeTruthy();
    // Chữ khớp (không dấu) được tô.
    expect(document.querySelector('mark')?.textContent).toBe('xuất kho');
    fireEvent.click(screen.getByRole('button', { name: /ABC Logistics/ }));
    expect(onOpen).toHaveBeenCalledWith('c1', 'm1');
    fireEvent.click(await screen.findByRole('button', { name: /SO-1042 \(xuat kho\)/ }));
    expect(orderOpen).toHaveBeenCalled();
    act(() => off());
  });

  it('tô chữ khớp không phân biệt dấu', () => {
    const { container } = render(<p>{highlightExcerpt('Cho mình xin hoá đơn VAT nhé', 'hoa don')}</p>);
    expect(container.querySelector('mark')?.textContent).toBe('hoá đơn');
  });
});
