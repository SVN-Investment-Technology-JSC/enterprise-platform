/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { closeContextMenu, ContextMenuRoot } from '@enterprise-platform/shared-ui/context-menu';
import { MonthView } from './month-view';

afterEach(() => act(() => closeContextMenu()));

function setup(canCreate: boolean) {
  const onCreateOnDay = jest.fn();
  const onOpenDay = jest.fn();
  render(
    <>
      <ContextMenuRoot />
      <MonthView
        items={[]}
        anchor={new Date(2026, 11, 1)}
        today={new Date(2026, 11, 5)}
        showSubject={false}
        narrow={false}
        canCreate={canCreate}
        onOpenItem={jest.fn()}
        onCreateOnDay={onCreateOnDay}
        onOpenDay={onOpenDay}
      />
    </>,
  );
  return { onCreateOnDay, onOpenDay };
}

describe('menu chuột phải của lịch tháng', () => {
  it('ô ngày: tạo sự kiện vào đúng ngày đó và xem lịch cả ngày', () => {
    const { onCreateOnDay } = setup(true);
    fireEvent.contextMenu(screen.getByLabelText('Ngày 15/12'), { button: 2, clientX: 5, clientY: 5 });
    const menu = screen.getByRole('menu', { name: 'Menu thao tác' });
    const labels = within(menu).getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels.slice(0, 2)).toEqual(['Tạo sự kiện ngày 15/12', 'Xem lịch ngày 15/12']);
    fireEvent.click(within(menu).getByText('Tạo sự kiện ngày 15/12'));
    expect((onCreateOnDay.mock.calls[0][0] as Date).getDate()).toBe(15);
  });

  it('không được tạo sự kiện thì chỉ có xem lịch ngày', () => {
    setup(false);
    fireEvent.contextMenu(screen.getByLabelText('Ngày 15/12'), { button: 2, clientX: 5, clientY: 5 });
    const labels = within(screen.getByRole('menu', { name: 'Menu thao tác' })).getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels).not.toContain('Tạo sự kiện ngày 15/12');
    expect(labels[0]).toBe('Xem lịch ngày 15/12');
  });
});
