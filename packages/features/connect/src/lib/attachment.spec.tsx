/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Attachment } from './attachment';
import type { ConnectBackend } from './connect-api';

function backend(): jest.Mocked<ConnectBackend> {
  return { attachmentUrl: jest.fn().mockResolvedValue({ url: 'https://files.test/anh-1.png', expiresAt: '' }) } as unknown as jest.Mocked<ConnectBackend>;
}

describe('Attachment: xem ảnh lớn bằng màn xem ảnh của chat nội bộ', () => {
  it('bấm vào ảnh mở màn xem vừa khung (100%); bấm ra ngoài, nút Đóng hay Esc đều đóng', async () => {
    render(<Attachment backend={backend()} id="a1" name="anh-1.png" isImage />);
    const trigger = await screen.findByRole('button', { name: 'Xem ảnh anh-1.png' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Xem ảnh' });
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('https://files.test/anh-1.png');
    expect(screen.getByRole('button', { name: 'Về vừa khung' }).textContent).toBe('100%');
    expect((screen.getByRole('button', { name: 'Thu nhỏ' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(dialog); // bấm vùng nền ngoài ảnh
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('phóng to từng nấc bằng nút +, bấm % để về vừa khung; bấm vào ảnh không đóng', async () => {
    render(<Attachment backend={backend()} id="a1" name="anh-1.png" isImage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Xem ảnh anh-1.png' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(dialog.querySelector('img') as HTMLImageElement);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Phóng to' }));
    expect(screen.getByRole('button', { name: 'Về vừa khung' }).textContent).toBe('125%');
    fireEvent.click(screen.getByRole('button', { name: 'Về vừa khung' }));
    expect(screen.getByRole('button', { name: 'Về vừa khung' }).textContent).toBe('100%');
  });

  it('Tải về lấy tệp qua API của Connect, không qua API tệp chat nội bộ', async () => {
    const b = backend();
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    const fetchMock = jest.fn().mockRejectedValue(new Error('offline'));
    (globalThis as { fetch?: unknown }).fetch = fetchMock;
    render(<Attachment backend={b} id="a1" name="anh-1.png" isImage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Xem ảnh anh-1.png' }));
    fireEvent.click(screen.getByRole('button', { name: /Tải về/ }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://files.test/anh-1.png', '_blank', 'noopener,noreferrer'));
    expect(b.attachmentUrl).toHaveBeenCalledWith('a1');
    open.mockRestore();
  });

  it('tệp không phải ảnh không có hộp xem ảnh', async () => {
    const b = backend();
    render(<Attachment backend={b} id="f1" name="bao-gia.pdf" isImage={false} contentType="application/pdf" />);
    await waitFor(() => expect(screen.getByRole('button', { name: /bao-gia\.pdf/ })).toBeTruthy());
    expect(b.attachmentUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
