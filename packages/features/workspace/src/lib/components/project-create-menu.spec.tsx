import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProjectCreateMenu, ProjectCreateSubmenu } from './project-create-menu';

afterEach(cleanup);

describe('ProjectCreateMenu (E8.T10)', () => {
  it('không có tạo từ hợp đồng: nút mở thẳng form thủ công, không có menu', () => {
    const onManual = jest.fn();
    render(<ProjectCreateMenu onManual={onManual} />);
    const button = screen.getByRole('button', { name: 'Tạo dự án' });
    expect(button.getAttribute('aria-haspopup')).toBeNull();
    fireEvent.click(button);
    expect(onManual).toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('rê chuột mở menu hai cách tạo; chọn thì gọi đúng hành động và đóng menu', () => {
    const onManual = jest.fn();
    const onFromContract = jest.fn();
    render(<ProjectCreateMenu onManual={onManual} onFromContract={onFromContract} />);
    const button = screen.getByRole('button', { name: 'Tạo dự án' });
    fireEvent.mouseEnter(button.parentElement as HTMLElement);
    expect(screen.getByRole('menuitem', { name: 'Tạo thủ công' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tạo từ hợp đồng (AI)' }));
    expect(onFromContract).toHaveBeenCalled();
    expect(onManual).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('rời chuột thì đóng sau một nhịp', () => {
    jest.useFakeTimers();
    render(<ProjectCreateMenu onManual={jest.fn()} onFromContract={jest.fn()} />);
    const host = screen.getByRole('button', { name: 'Tạo dự án' }).parentElement as HTMLElement;
    fireEvent.mouseEnter(host);
    fireEvent.mouseLeave(host);
    expect(screen.getByRole('menu')).toBeTruthy();
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(screen.queryByRole('menu')).toBeNull();
    jest.useRealTimers();
  });
});

describe('ProjectCreateSubmenu (E8.T10)', () => {
  it('rê chuột vào "Dự án mới" mở menu con; bàn phím mũi tên cũng mở', () => {
    const onManual = jest.fn();
    render(<ProjectCreateSubmenu onManual={onManual} onFromContract={jest.fn()} />);
    const parent = screen.getByRole('menuitem', { name: 'Dự án mới' });
    fireEvent.mouseEnter(parent.parentElement as HTMLElement);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tạo thủ công' }));
    expect(onManual).toHaveBeenCalled();
    cleanup();
    render(<ProjectCreateSubmenu onManual={jest.fn()} onFromContract={jest.fn()} />);
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Dự án mới' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('menuitem', { name: 'Tạo từ hợp đồng (AI)' })).toBeTruthy();
  });
});
