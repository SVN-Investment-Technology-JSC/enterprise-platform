/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { WorkItem } from '@enterprise-platform/contracts-workspace';
import { closeContextMenu, ContextMenuRoot } from '@enterprise-platform/shared-ui/context-menu';
import { TabKanban } from './tab-kanban';

jest.mock('./use-directory', () => ({ useDirectory: () => ({ nameOf: () => 'Trần An' }) }));

const card = {
  id: 'w1',
  projectId: 'p1',
  code: 'CV001',
  title: 'Lắp tủ điện',
  itemType: 'task',
  executionType: 'manual',
  status: 'todo',
  priority: 'normal',
  progressPercent: 0,
} as unknown as WorkItem;

const menuLabels = () =>
  within(screen.getByRole('menu', { name: 'Menu thao tác' }))
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

afterEach(() => act(() => closeContextMenu()));

describe('menu chuột phải của thẻ Kanban', () => {
  it('có quyền ghi: Mở, Chuyển sang (đúng các cột chuyển tới được) gọi cùng hàm đổi trạng thái như kéo thả', async () => {
    const onChangeStatus = jest.fn(async () => undefined);
    const onOpen = jest.fn();
    render(
      <>
        <ContextMenuRoot />
        <TabKanban items={[card]} canWrite onOpen={onOpen} onChangeStatus={onChangeStatus} />
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Lắp tủ điện'), { button: 2, clientX: 5, clientY: 5 });
    expect(menuLabels().slice(0, 2)).toEqual(['Mở công việc', 'Chuyển sang']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chuyển sang' }));
    const sub = screen.getByRole('menu', { name: 'Chuyển sang' });
    const first = within(sub).getAllByRole('menuitem')[0];
    await act(async () => {
      fireEvent.click(first);
    });
    expect(onChangeStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }), expect.any(String));
  });

  it('chỉ có quyền xem: không có "Chuyển sang"', () => {
    render(
      <>
        <ContextMenuRoot />
        <TabKanban items={[card]} canWrite={false} onOpen={jest.fn()} onChangeStatus={jest.fn()} />
      </>,
    );
    fireEvent.contextMenu(screen.getByText('Lắp tủ điện'), { button: 2, clientX: 5, clientY: 5 });
    expect(menuLabels()).not.toContain('Chuyển sang');
    expect(menuLabels()).toContain('Sao chép mã');
  });
});
