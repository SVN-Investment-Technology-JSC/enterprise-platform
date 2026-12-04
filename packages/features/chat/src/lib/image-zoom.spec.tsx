/** @jest-environment jsdom */
import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ImageLightbox, zoomAround } from './attachments';

const attachment = { id: 'a1', fileName: 'bang.png', isImage: true } as unknown as ChatAttachmentView;

function open() {
  const onClose = jest.fn();
  render(<ImageLightbox url="/x.png" attachment={attachment} onClose={onClose} />);
  const viewer = screen.getByRole('dialog', { name: 'Xem ảnh' });
  return { viewer, onClose, image: within(viewer).getByRole('img') as HTMLImageElement };
}

describe('zoomAround', () => {
  it('giữ điểm dưới con trỏ đứng yên và không vượt giới hạn', () => {
    const view = zoomAround({ scale: 1, x: 0, y: 0 }, 2, 100, 50);
    expect(view).toEqual({ scale: 2, x: -100, y: -50 });
    expect(zoomAround(view, 99, 0, 0).scale).toBe(8);
    expect(zoomAround(view, 0.2, 0, 0)).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe('ImageLightbox zoom', () => {
  it('nút + và − đổi tỉ lệ, bấm tỉ lệ để về vừa khung', () => {
    const { viewer, image } = open();
    expect(within(viewer).getByRole('button', { name: 'Về vừa khung' }).textContent).toBe('100%');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Phóng to' }));
    expect(within(viewer).getByRole('button', { name: 'Về vừa khung' }).textContent).toBe('125%');
    expect(image.style.transform).toContain('scale(1.25)');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Về vừa khung' }));
    expect(image.style.transform).toContain('scale(1)');
  });

  it('cuộn chuột phóng to, bấm đúp phóng to rồi về lại', () => {
    const { viewer, image } = open();
    fireEvent.wheel(viewer, { deltaY: -300, clientX: 10, clientY: 10 });
    expect(Number(/scale\(([\d.]+)\)/.exec(image.style.transform)?.[1])).toBeGreaterThan(1);
    fireEvent.doubleClick(image);
    expect(image.style.transform).toContain('scale(1)');
    fireEvent.doubleClick(image);
    expect(image.style.transform).toContain('scale(2.5)');
  });

  it('phím +, 0 và bấm vào ảnh không đóng, bấm nền thì đóng', () => {
    const { viewer, image, onClose } = open();
    fireEvent.keyDown(window, { key: '+' });
    expect(image.style.transform).toContain('scale(1.25)');
    fireEvent.keyDown(window, { key: '0' });
    expect(image.style.transform).toContain('scale(1)');
    fireEvent.click(image);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(viewer);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
