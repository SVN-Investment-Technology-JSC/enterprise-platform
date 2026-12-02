/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';

const make = (): { items: MenuItemSpec[]; picked: jest.Mock; muted: jest.Mock } => {
  const picked = jest.fn();
  const muted = jest.fn();
  return {
    picked,
    muted,
    items: [
      { id: 'pin', label: 'Ghim hội thoại', onSelect: picked },
      {
        id: 'mute',
        label: 'Tắt thông báo',
        children: [
          { id: 'm1', label: 'Trong 1 giờ', onSelect: muted },
          { id: 'm2', label: 'Cho đến khi mở lại', onSelect: muted },
        ],
      },
      { id: 'del', label: 'Xoá hội thoại', danger: true, separatorBefore: true, onSelect: jest.fn() },
    ],
  };
};

describe('ConversationMenu', () => {
  it('mở với mục đầu được focus; chọn một mục gọi hành động rồi đóng', () => {
    const { items, picked } = make();
    const onClose = jest.fn();
    render(<ConversationMenu x={10} y={10} items={items} label="Tuỳ chọn" onClose={onClose} />);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ghim hội thoại' }));
    expect(picked).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('phím ↓ ↑ Home End di chuyển giữa các mục (vòng quanh)', () => {
    const { items } = make();
    render(<ConversationMenu x={10} y={10} items={items} label="Tuỳ chọn" onClose={jest.fn()} />);
    const [first, second, third] = screen.getAllByRole('menuitem');
    fireEvent.keyDown(first!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: 'End' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(third);
  });

  it('→ mở menu con và focus mục đầu; ← quay về mục cha mà không đóng menu', () => {
    const { items } = make();
    const onClose = jest.fn();
    render(<ConversationMenu x={10} y={10} items={items} label="Tuỳ chọn" onClose={onClose} />);
    const parent = screen.getByRole('menuitem', { name: 'Tắt thông báo' });
    fireEvent.keyDown(parent, { key: 'ArrowRight' });
    const sub = screen.getByRole('menuitem', { name: 'Trong 1 giờ' });
    expect(document.activeElement).toBe(sub);
    fireEvent.keyDown(sub, { key: 'ArrowLeft' });
    expect(screen.queryByRole('menuitem', { name: 'Trong 1 giờ' })).toBeNull();
    expect(document.activeElement).toBe(parent);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('chọn mục của menu con gọi hành động và đóng cả menu', () => {
    const { items, muted } = make();
    const onClose = jest.fn();
    render(<ConversationMenu x={10} y={10} items={items} label="Tuỳ chọn" onClose={onClose} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi mở lại' }));
    expect(muted).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('Esc đóng menu; bấm ra ngoài đóng menu; bấm trong menu thì không', () => {
    const { items } = make();
    const onClose = jest.fn();
    const { unmount } = render(<ConversationMenu x={10} y={10} items={items} label="Tuỳ chọn" onClose={onClose} />);
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getAllByRole('menuitem')[0]!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('Esc trong menu con chỉ đóng menu con', () => {
    const { items } = make();
    const onClose = jest.fn();
    render(<ConversationMenu x={10} y={10} items={items} label="Tuỳ chọn" onClose={onClose} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tắt thông báo' }));
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Trong 1 giờ' }), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('menuitem', { name: 'Trong 1 giờ' })).toBeNull();
  });

  it('dịch vào trong khi toạ độ sát mép màn hình', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 232 });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 200 });
    const { items } = make();
    render(<ConversationMenu x={window.innerWidth - 5} y={window.innerHeight - 5} items={items} label="Tuỳ chọn" onClose={jest.fn()} />);
    const box = screen.getByRole('menu').parentElement as HTMLElement;
    expect(parseFloat(box.style.left)).toBeLessThanOrEqual(window.innerWidth - 232);
    expect(parseFloat(box.style.top)).toBeLessThanOrEqual(window.innerHeight - 200);
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)['offsetWidth'];
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)['offsetHeight'];
  });
});
