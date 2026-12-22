/**
 * @jest-environment jsdom
 */
import type { CorrespondenceConfig } from '@enterprise-platform/contracts-correspondence';
import { fireEvent, render, screen } from '@testing-library/react';
import { loadLetter } from '../correspondence-api';
import { LetterDrawer, stepStatus } from './letter-drawer';

jest.mock('../correspondence-api', () => ({
  ...jest.requireActual('../correspondence-api'),
  loadLetter: jest.fn(),
}));

const loadLetterMock = loadLetter as jest.MockedFunction<typeof loadLetter>;

function open() {
  const onClose = jest.fn();
  render(
    <LetterDrawer
      letterId="letter-1"
      config={{} as CorrespondenceConfig}
      onClose={onClose}
      onChanged={jest.fn()}
      onOpenLetter={jest.fn()}
    />,
  );
  const drawer = screen.getByRole('dialog', { name: 'Chi tiết công văn' });
  const backdrop = drawer.parentElement as HTMLElement;
  return { onClose, drawer, backdrop };
}

describe('LetterDrawer', () => {
  beforeEach(() => {
    // Chưa tải xong: ngăn vẫn có đầu ngăn và nút đóng.
    loadLetterMock.mockReturnValue(new Promise(() => undefined));
  });

  it('closes when clicking the dimmed area outside the drawer', () => {
    const { onClose, backdrop } = open();
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open for clicks inside the drawer or a drag that ends outside it', () => {
    const { onClose, drawer, backdrop } = open();
    fireEvent.mouseDown(drawer);
    fireEvent.click(drawer);
    // Kéo chọn chữ từ trong ngăn ra ngoài: nhấn trong, thả ngoài.
    fireEvent.mouseDown(drawer);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes with the close button', () => {
    const { onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('stepStatus (nhãn trạng thái bước)', () => {
  it('bước phòng ban xử lý đang chạy là "Đang xử lý", không phải "Đang chờ duyệt"', () => {
    expect(stepStatus({ status: 'active', type: 'process' }).label).toBe('Đang xử lý');
    expect(stepStatus({ status: 'active', type: 'check' }).label).toBe('Đang kiểm tra');
    expect(stepStatus({ status: 'active', type: 'approve' }).label).toBe('Đang chờ duyệt');
  });

  it('bước vừa bị trả lại là "Không đạt"; đã xong là "Đạt"; chưa tới là "Chưa tới"', () => {
    expect(stepStatus({ status: 'waiting', type: 'approve', decision: 'returned' }).label).toBe('Không đạt');
    expect(stepStatus({ status: 'done', type: 'approve', decision: 'approved' }).label).toBe('Đạt');
    expect(stepStatus({ status: 'waiting', type: 'approve' }).label).toBe('Chưa tới');
  });
});
