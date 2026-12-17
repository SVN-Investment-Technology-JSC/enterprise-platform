import { fireEvent, render, screen } from '@testing-library/react';
import { ScreenAgentHud } from './screen-agent-hud';
import type { ScreenHudState } from './screen-agent-types';

describe('ScreenAgentHud', () => {
  function makeHudState(overrides: Partial<ScreenHudState> = {}): ScreenHudState {
    return {
      runId: 'run-hud',
      task: 'Lọc danh sách nhân viên phòng Kỹ thuật',
      status: 'running',
      step: 2,
      maxSteps: 12,
      actionLabel: 'Đang bấm "Lọc dữ liệu"',
      ...overrides,
    };
  }

  it('không hiển thị khi state là null hoặc đã hoàn thành', () => {
    const { container, rerender } = render(
      <ScreenAgentHud state={null} onStop={jest.fn()} onOpenChat={jest.fn()} onConfirmDecision={jest.fn()} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <ScreenAgentHud
        state={makeHudState({ status: 'completed' })}
        onStop={jest.fn()}
        onOpenChat={jest.fn()}
        onConfirmDecision={jest.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('hiển thị HUD được gắn cờ ignore, hỗ trợ nút Mở chat, nút Dừng và bắt phím Escape ở pha capture', () => {
    const onStop = jest.fn();
    const onOpenChat = jest.fn();

    render(
      <ScreenAgentHud
        state={makeHudState()}
        onStop={onStop}
        onOpenChat={onOpenChat}
        onConfirmDecision={jest.fn()}
      />,
    );

    const hud = document.getElementById('savina-screen-agent-hud');
    expect(hud).not.toBeNull();
    expect(hud?.getAttribute('data-page-agent-ignore')).toBe('true');
    expect(hud?.getAttribute('data-browser-use-ignore')).toBe('true');
    expect(hud?.getAttribute('data-screen-agent-hud')).toBe('true');

    expect(screen.getByText('Bước 2/12')).toBeTruthy();
    expect(screen.getByText('Đang bấm "Lọc dữ liệu"')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Mở chat' }));
    expect(onOpenChat).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dừng (Esc)' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it('hiển thị hộp thoại Confirm Gate được gắn cờ ignore và gửi lựa chọn Cho phép bấm / Dừng lại', () => {
    const onConfirmDecision = jest.fn();

    render(
      <ScreenAgentHud
        state={makeHudState({
          status: 'confirming',
          confirm: {
            id: 'confirm-1',
            runId: 'run-hud',
            action: 'click',
            label: 'Xóa chứng từ',
            risk: 'destructive',
            rect: { top: 200, left: 300, width: 120, height: 40 },
          },
        })}
        onStop={jest.fn()}
        onOpenChat={jest.fn()}
        onConfirmDecision={onConfirmDecision}
      />,
    );

    const dialog = screen.getByRole('alertdialog', { name: 'Xác nhận thao tác Trợ lý' });
    expect(dialog.getAttribute('data-page-agent-ignore')).toBe('true');
    expect(dialog.getAttribute('data-browser-use-ignore')).toBe('true');
    expect(dialog.textContent).toContain('Trợ lý sắp bấm Xóa chứng từ');

    fireEvent.click(screen.getByRole('button', { name: 'Cho phép bấm' }));
    expect(onConfirmDecision).toHaveBeenCalledWith('confirm-1', true);

    fireEvent.click(screen.getByRole('button', { name: 'Dừng lại' }));
    expect(onConfirmDecision).toHaveBeenCalledWith('confirm-1', false);
  });
});
