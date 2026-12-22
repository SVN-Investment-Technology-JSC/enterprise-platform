/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Attachment } from './attachment';
import type { ConnectBackend } from './connect-api';

function backend(): jest.Mocked<ConnectBackend> {
  return { attachmentUrl: jest.fn().mockResolvedValue({ url: 'https://files.test/anh-1.png', expiresAt: '' }) } as unknown as jest.Mocked<ConnectBackend>;
}

describe('Attachment: xem ảnh lớn', () => {
  it('bấm vào ảnh mở hộp xem; bấm ra ngoài, nút Đóng hay Esc đều đóng', async () => {
    render(<Attachment backend={backend()} id="a1" name="anh-1.png" isImage />);
    const trigger = await screen.findByRole('button', { name: 'Xem ảnh anh-1.png' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Xem ảnh anh-1.png' });
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('https://files.test/anh-1.png');
    expect(screen.getByRole('link', { name: 'Mở ở tab mới' }).getAttribute('href')).toBe('https://files.test/anh-1.png');

    fireEvent.click(dialog); // bấm vùng nền ngoài ảnh
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('bấm vào chính ảnh chỉ phóng to, không đóng hộp', async () => {
    render(<Attachment backend={backend()} id="a1" name="anh-1.png" isImage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Xem ảnh anh-1.png' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(dialog.querySelector('img') as HTMLImageElement);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thu nhỏ' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thu nhỏ' }));
    expect(screen.getByRole('button', { name: 'Phóng to' })).toBeTruthy();
  });

  it('tệp không phải ảnh không có hộp xem ảnh', async () => {
    const b = backend();
    render(<Attachment backend={b} id="f1" name="bao-gia.pdf" isImage={false} contentType="application/pdf" />);
    await waitFor(() => expect(screen.getByRole('button', { name: /bao-gia\.pdf/ })).toBeTruthy());
    expect(b.attachmentUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
