/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { closeContextMenu, ContextMenuRoot } from '@enterprise-platform/shared-ui/context-menu';
import { useShellContextMenu } from './shell-context-menu';

function Shell({ onViewChange, onQuickSearch }: { onViewChange: (id: 'a' | 'b' | 'c') => void; onQuickSearch?: () => void }) {
  useShellContextMenu<'a' | 'b' | 'c'>({
    nav: [
      { id: 'a', label: 'Tổng quan' },
      { id: 'b', label: 'Đơn từ', parent: 'Phê duyệt' },
      { id: 'c', label: 'Ẩn', hidden: true },
    ],
    view: 'a',
    onViewChange,
    onQuickSearch,
  });
  return (
    <main>
      <div data-ctx-page-actions="">
        <button type="button">+ Tạo đơn</button>
      </div>
      <p>Vùng trống</p>
    </main>
  );
}

afterEach(() => act(() => closeContextMenu()));

describe('useShellContextMenu', () => {
  it('menu chung có "Đi tới" các trang trên thanh bên (bỏ trang đang xem và trang ẩn), nút đầu trang và tìm nhanh', () => {
    const onViewChange = jest.fn();
    const onQuickSearch = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <Shell onViewChange={onViewChange} onQuickSearch={onQuickSearch} />
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Vùng trống'), { button: 2, clientX: 10, clientY: 10 });
    const menu = screen.getByRole('menu', { name: 'Menu thao tác' });
    const labels = within(menu).getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels[0]).toBe('+ Tạo đơn');
    expect(labels).toContain('Tìm nhanh trong ERPCtrl+K');
    fireEvent.click(within(menu).getByText('Đi tới'));
    const sub = screen.getByRole('menu', { name: 'Đi tới' });
    expect(within(sub).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Phê duyệt › Đơn từ']);
    fireEvent.click(within(sub).getByText('Phê duyệt › Đơn từ'));
    expect(onViewChange).toHaveBeenCalledWith('b');
  });
});
