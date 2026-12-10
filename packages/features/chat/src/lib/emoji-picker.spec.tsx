/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EmojiPicker, EMOJI_TOGGLE_ATTR } from './emoji-picker';

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));

const cp = (...points: number[]) => String.fromCodePoint(...points);

function mockNarrow(narrow: boolean) {
  window.matchMedia = jest.fn((query: string) => ({ matches: narrow && query.includes('max-width'), media: query, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as unknown as typeof window.matchMedia;
}

function setup(props: Partial<Parameters<typeof EmojiPicker>[0]> = {}) {
  const onPick = jest.fn();
  const onSendSticker = jest.fn();
  const onClose = jest.fn();
  render(<EmojiPicker onPick={onPick} onSendSticker={onSendSticker} onClose={onClose} {...props} />);
  return { onPick, onSendSticker, onClose };
}

beforeEach(() => {
  window.localStorage.clear();
  mockNarrow(false);
});

describe('bảng emoji và nhãn dán', () => {
  it('có hai tab Nhãn dán / Emoji, mở ở Nhãn dán và nhớ tab đã chọn', async () => {
    const view = render(<EmojiPicker onPick={jest.fn()} onSendSticker={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Chọn emoji và nhãn dán' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Nhãn dán' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Emoji' }));
    expect(await screen.findByLabelText('Tìm emoji')).toBeTruthy();
    view.unmount();
    render(<EmojiPicker onPick={jest.fn()} onSendSticker={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByRole('tab', { name: 'Emoji' }).getAttribute('aria-selected')).toBe('true');
  });

  it('phím mũi tên đổi tab', () => {
    setup();
    fireEvent.keyDown(screen.getByRole('tablist', { name: 'Loại' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Emoji' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tablist', { name: 'Loại' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Nhãn dán' }).getAttribute('aria-selected')).toBe('true');
  });

  it('không có onSendSticker thì chỉ có emoji, không có tab', async () => {
    render(<EmojiPicker onPick={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByRole('tablist', { name: 'Loại' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Chọn biểu tượng cảm xúc' })).toBeTruthy();
    expect(await screen.findByLabelText('Tìm emoji')).toBeTruthy();
  });

  describe('nhãn dán', () => {
    it('hiện các bộ; bấm một nhãn dán là gửi ngay, ghi vào "Gần đây" và bảng vẫn mở', async () => {
      const { onSendSticker, onClose } = setup();
      const packs = screen.getByRole('tablist', { name: 'Bộ nhãn dán' });
      expect(within(packs).getByRole('tab', { name: 'Vui vẻ' })).toBeTruthy();
      expect(within(packs).getByRole('tab', { name: 'Gần đây' })).toBeTruthy();
      fireEvent.click(within(packs).getByRole('tab', { name: 'Yêu thương' }));
      fireEvent.click(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })[0]);
      expect(onSendSticker).toHaveBeenCalledWith('noto-1f970');
      expect(onClose).not.toHaveBeenCalled();
      expect(JSON.parse(window.localStorage.getItem('ep-chat-sticker-recent') as string)).toEqual(['noto-1f970']);
      fireEvent.click(within(packs).getByRole('tab', { name: 'Gần đây' }));
      expect(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })).toHaveLength(1);
    });

    it('đánh dấu yêu thích bằng sao và xem lại ở tab Yêu thích', () => {
      setup();
      const star = screen.getAllByRole('button', { name: 'Yêu thích' })[0];
      fireEvent.click(star);
      expect(JSON.parse(window.localStorage.getItem('ep-chat-sticker-favorite') as string)).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Bỏ yêu thích' })).toHaveLength(1);
      fireEvent.click(within(screen.getByRole('tablist', { name: 'Bộ nhãn dán' })).getByRole('tab', { name: 'Yêu thích' }));
      expect(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Bỏ yêu thích' }));
      expect(screen.getByText('Chưa có nhãn dán yêu thích')).toBeTruthy();
    });

    it('chưa dùng nhãn dán nào thì tab Gần đây báo trống và mở sẵn bộ đầu tiên', () => {
      setup();
      expect(screen.getByRole('tab', { name: 'Vui vẻ' }).getAttribute('aria-selected')).toBe('true');
      fireEvent.click(screen.getByRole('tab', { name: 'Gần đây' }));
      expect(screen.getByText('Chưa dùng nhãn dán nào')).toBeTruthy();
    });

    it('mở ở Gần đây khi đã có nhãn dán dùng gần đây; id lạ trong bộ nhớ bị bỏ', () => {
      window.localStorage.setItem('ep-chat-sticker-recent', JSON.stringify(['noto-1f44d', 'noto-khong-co']));
      setup();
      expect(screen.getByRole('tab', { name: 'Gần đây' }).getAttribute('aria-selected')).toBe('true');
      expect(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })).toHaveLength(1);
    });

    it('tìm nhãn dán không phân biệt dấu', () => {
      setup();
      fireEvent.change(screen.getByLabelText('Tìm nhãn dán'), { target: { value: 'KHÓC' } });
      expect(screen.getAllByRole('button', { name: 'Gửi nhãn dán' }).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByRole('tablist', { name: 'Bộ nhãn dán' })).toBeNull();
      fireEvent.change(screen.getByLabelText('Tìm nhãn dán'), { target: { value: 'zzzzqq' } });
      expect(screen.getByText('Không có nhãn dán phù hợp')).toBeTruthy();
    });

    it('nút ⓘ hiện nguồn nhãn dán', () => {
      setup();
      expect(screen.queryByText(/Noto Emoji Animation/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Nguồn nhãn dán' }));
      expect(screen.getByText(/Noto Emoji Animation.*CC BY 4\.0/)).toBeTruthy();
    });
  });

  describe('emoji', () => {
    const openEmoji = async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Emoji' }));
      await waitFor(() => expect(screen.getAllByRole('gridcell').length).toBeGreaterThan(20));
    };

    it('lưới đủ nhóm có biểu tượng tab; chỉ dựng các dòng đang thấy (ảo hoá)', async () => {
      setup();
      await openEmoji();
      expect(within(screen.getByRole('tablist', { name: 'Nhóm emoji' })).getAllByRole('tab').length).toBeGreaterThanOrEqual(8);
      expect(screen.getAllByRole('gridcell').length).toBeLessThan(400);
    });

    it('chọn emoji chèn vào ô soạn, ghi "Dùng gần đây" (lên đầu lưới) và giữ bảng mở', async () => {
      const { onPick, onClose } = setup();
      await openEmoji();
      fireEvent.click(screen.getAllByRole('gridcell')[0]);
      expect(onPick).toHaveBeenCalledWith(cp(0x1f600));
      expect(onClose).not.toHaveBeenCalled();
      expect(JSON.parse(window.localStorage.getItem('ep-chat-emoji-recent-v2') as string)).toEqual([cp(0x1f600)]);
      expect(await screen.findByText('Dùng gần đây')).toBeTruthy();
    });

    it('tìm không dấu: gõ "trai tim" ra các trái tim; xoá từ khoá về danh sách đầy đủ', async () => {
      const { onPick } = setup();
      await openEmoji();
      fireEvent.change(screen.getByLabelText('Tìm emoji'), { target: { value: 'trai tim' } });
      await waitFor(() => expect(screen.getByText('Kết quả')).toBeTruthy());
      const cell = screen.getAllByRole('gridcell')[0];
      expect(cell.getAttribute('aria-label')).toContain('trái tim');
      fireEvent.click(cell);
      expect(onPick).toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText('Tìm emoji'), { target: { value: 'zzzzqqq' } });
      expect(await screen.findByText('Không có emoji phù hợp')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Xoá từ khoá' }));
      await waitFor(() => expect(screen.getAllByRole('gridcell').length).toBeGreaterThan(20));
    });

    it('chọn màu da được giữ lại và áp cho emoji có màu da', async () => {
      setup();
      await openEmoji();
      fireEvent.click(screen.getByRole('button', { name: 'Chọn màu da' }));
      fireEvent.click(screen.getByRole('option', { name: 'Màu da trung bình' }));
      expect(window.localStorage.getItem('ep-chat-emoji-tone')).toBe('3');
      fireEvent.change(screen.getByLabelText('Tìm emoji'), { target: { value: 'vay tay' } });
      await waitFor(() => expect(screen.getAllByRole('gridcell').some((cell) => cell.textContent === cp(0x1f44b, 0x1f3fd))).toBe(true));
    });

    it('phím mũi tên di chuyển giữa các ô (chỉ một ô có tab-stop)', async () => {
      setup();
      await openEmoji();
      const cells = () => screen.getAllByRole('gridcell');
      expect(cells().filter((cell) => cell.getAttribute('tabindex') === '0')).toHaveLength(1);
      const grid = screen.getByRole('grid', { name: 'Danh sách emoji' });
      cells()[0].focus();
      fireEvent.keyDown(grid, { key: 'ArrowRight' });
      await waitFor(() => expect(document.activeElement).toBe(cells()[1]));
      fireEvent.keyDown(grid, { key: 'ArrowDown' });
      await waitFor(() => expect(document.activeElement?.getAttribute('data-cell')).not.toBe('1'));
      fireEvent.keyDown(grid, { key: 'Home' });
      await waitFor(() => expect(document.activeElement?.getAttribute('data-cell')).toBe('0'));
    });
  });

  describe('đóng bảng', () => {
    it('Esc đóng và báo lý do để trả tiêu điểm về ô soạn', () => {
      const { onClose } = setup();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledWith('escape');
    });

    it('bấm ra ngoài đóng; bấm trong bảng hoặc vào nút mở bảng thì không (để nút tự đóng)', () => {
      const { onClose } = setup();
      const toggle = document.createElement('button');
      toggle.setAttribute(EMOJI_TOGGLE_ATTR, '');
      document.body.appendChild(toggle);
      fireEvent.pointerDown(screen.getByRole('dialog'));
      fireEvent.pointerDown(toggle);
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.pointerDown(document.body);
      expect(onClose).toHaveBeenCalledTimes(1);
      toggle.remove();
    });
  });

  describe('cửa sổ hẹp', () => {
    it('trượt từ đáy trong lớp phủ gắn vào body; gửi nhãn dán thì tự đóng', async () => {
      mockNarrow(true);
      const onClose = jest.fn();
      const onSendSticker = jest.fn();
      const { container } = render(<EmojiPicker onPick={jest.fn()} onSendSticker={onSendSticker} onClose={onClose} />);
      const dialog = screen.getByRole('dialog', { name: 'Chọn emoji và nhãn dán' });
      expect(container.contains(dialog)).toBe(false);
      expect(document.body.contains(dialog)).toBe(true);
      expect(dialog.className).toContain('pickerSheet');
      await act(async () => {
        fireEvent.click(screen.getAllByRole('button', { name: 'Gửi nhãn dán' })[0]);
      });
      expect(onSendSticker).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });

    it('khi nơi dùng đặt lớp riêng (chat cuộc gọi) thì luôn là bảng nổi tại chỗ', () => {
      mockNarrow(true);
      const { container } = render(<EmojiPicker className="rieng" onPick={jest.fn()} onClose={jest.fn()} />);
      const dialog = screen.getByRole('dialog');
      expect(container.contains(dialog)).toBe(true);
      expect(dialog.className).toContain('pickerPopover');
      expect(dialog.className).toContain('rieng');
    });
  });
});
