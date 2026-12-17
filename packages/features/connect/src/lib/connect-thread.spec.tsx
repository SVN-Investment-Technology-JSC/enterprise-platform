/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConnectBackend } from './connect-api';
import { ConnectThread } from './connect-thread';
import { stickerGlyph } from './extras';

jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));

const msg = (over: Record<string, unknown>) => ({ id: 'm', conversationId: 'c1', senderId: 'staff-1', senderType: 'staff', senderName: 'Nhân viên An', kind: 'text', body: 'x', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: '2026-12-16T09:00:00Z', updatedAt: '', seq: 1, ...over });

const mockRealtime: { signal: () => void } = { signal: () => undefined };
jest.mock('./connect-realtime', () => ({
  useConnectRealtime: (_kind: string, onSignal: () => void) => {
    mockRealtime.signal = onSignal;
  },
}));

function backend(): jest.Mocked<ConnectBackend> {
  const page = {
    conversation: { kind: 'direct' },
    messages: [msg({ id: 'm1', sticker: 'noto-1f600', body: '[Nhãn dán]' }), msg({ id: 'm2', body: 'Vị trí', location: { lat: 10.5, lng: 106.5, accuracy: null, label: 'Kho', live: false } }),
      msg({ id: 'm3', body: '', attachments: [{ id: 'a1', fileName: 'ghi-am.webm', contentType: 'audio/webm', sizeBytes: 10, isImage: false }] })],
    hasMore: false, members: [], people: [{ id: 'staff-1', type: 'staff', displayName: 'Nhân viên An' }], pins: [],
  };
  return {
    kind: 'customer', conversations: jest.fn(), page: jest.fn().mockResolvedValue(page), send: jest.fn().mockResolvedValue({ message: {} }), edit: jest.fn(), recall: jest.fn(), react: jest.fn(), pin: jest.fn(),
    markRead: jest.fn().mockResolvedValue(undefined), search: jest.fn(), upload: jest.fn(), attachmentUrl: jest.fn().mockResolvedValue({ url: 'https://files.test/a1', expiresAt: '' }),
    shared: jest.fn().mockResolvedValue({ items: [{ kind: 'link', key: 'k', messageId: 'm', senderId: 's', createdAt: '', attachment: null, url: 'https://example.com/x', isVideo: false }], hasMore: false, nextBefore: null }),
  } as unknown as jest.Mocked<ConnectBackend>;
}

describe('ConnectThread (cổng khách): nhãn dán, vị trí, âm thanh, thông tin hội thoại', () => {
  it('hiện nhãn dán bằng ký tự, vị trí là liên kết bản đồ, ghi âm có trình phát', async () => {
    const b = backend();
    render(<ConnectThread backend={b} conversationId="c1" meId="cus-1" title="Công ty" />);
    expect((await screen.findByLabelText('Nhãn dán', { selector: 'span' })).textContent).toBe(stickerGlyph('noto-1f600'));
    expect(stickerGlyph('noto-1f600')).toBe('\u{1F600}');
    const link = screen.getByRole('link', { name: /Kho/ });
    expect(link.getAttribute('href')).toContain('mlat=10.5&mlon=106.5');
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://files.test/a1'));
  });

  it('gửi nhãn dán và vị trí từ menu "+" đúng backend; mục ảnh/tệp/liên kết tải mục chia sẻ', async () => {
    const b = backend();
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (ok: (p: { coords: { latitude: number; longitude: number; accuracy: number } }) => void) => ok({ coords: { latitude: 10.1, longitude: 106.2, accuracy: 20 } }) } });
    const view = render(<ConnectThread backend={b} conversationId="c1" meId="cus-1" title="Công ty" />);
    await screen.findByLabelText('Nhãn dán', { selector: 'span' });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Nhãn dán' }));
    fireEvent.click((await screen.findByRole('menu', { name: 'Chọn nhãn dán' })).querySelector('button') as HTMLElement);
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ body: '', sticker: expect.stringMatching(/^noto-/) })));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gửi vị trí' }));
    await waitFor(() => expect(b.send).toHaveBeenCalledWith('c1', expect.objectContaining({ location: { lat: 10.1, lng: 106.2, accuracy: 20 } })));
    view.rerender(<ConnectThread backend={b} conversationId="c1" meId="cus-1" title="Công ty" sharedOpen />);
    await waitFor(() => expect(b.shared).toHaveBeenCalledWith('c1', 'media', undefined));
    fireEvent.click(screen.getByRole('tab', { name: 'Liên kết' }));
    expect(await screen.findByText('https://example.com/x')).toBeTruthy();
  });

  it('đầu khung nhận nhân viên đang chat (người gửi tin nhân viên gần nhất) để hiện tên và ảnh cho khách', async () => {
    const b = backend();
    const header = jest.fn((agent: { id: string | null; name: string } | null) => <span data-testid="agent">{agent?.name}</span>);
    render(<ConnectThread backend={b} conversationId="c1" meId="cus-1" title="Công ty" header={header} />);
    await screen.findByLabelText('Nhãn dán', { selector: 'span' });
    expect(screen.getByTestId('agent').textContent).toBe('Nhân viên An');
    expect(header).toHaveBeenLastCalledWith({ id: 'staff-1', name: 'Nhân viên An' });
  });

  it('đánh dấu đã đọc MỘT lần cho tin cuối: tải lại do tín hiệu realtime không gọi lại, chỉ gọi khi có tin mới', async () => {
    const b = backend();
    render(<ConnectThread backend={b} conversationId="c1" meId="cus-1" title="Công ty" />);
    await screen.findByLabelText('Nhãn dán', { selector: 'span' });
    await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(1));
    // Tín hiệu realtime làm tải lại cùng một trang: KHÔNG được gọi markRead nữa (nếu gọi, máy chủ phát sự kiện mới => vòng lặp vô tận).
    for (let i = 0; i < 3; i += 1) {
      mockRealtime.signal();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(b.page.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(b.markRead).toHaveBeenCalledTimes(1);
    // Có tin mới ở cuối: đọc lại đúng một lần.
    const page = await b.page('c1');
    b.page.mockResolvedValue({ ...page, messages: [...page.messages, msg({ id: 'm9', body: 'tin mới' })] } as never);
    mockRealtime.signal();
    await waitFor(() => expect(b.markRead).toHaveBeenCalledTimes(2));
  });
});
