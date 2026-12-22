import type { AssistantScreenStatus } from '@enterprise-platform/contracts-assistant';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ScreenAgentHud, type ScreenAgentHudProps } from './screen-agent-hud';
import type { ScreenHudState } from './screen-agent-types';
import { resetGreetedPages } from './use-ask-island';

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

function hud(props: Partial<ScreenAgentHudProps> = {}) {
  return (
    <ScreenAgentHud state={null} onStop={jest.fn()} onOpenChat={jest.fn()} onConfirmDecision={jest.fn()} {...props} />
  );
}

const island = () => document.getElementById('savina-screen-agent-hud');
const isExpanded = () => island()?.hasAttribute('data-expanded') ?? false;
const tone = () => island()?.getAttribute('data-tone');

describe('ScreenAgentHud', () => {
  it('không hiển thị khi chưa có phiên', () => {
    const { container, rerender } = render(hud());
    expect(container.firstChild).toBeNull();
    rerender(hud({ state: makeHudState({ status: 'completed' }) }));
    expect(container.firstChild).toBeNull();
  });

  it('đang chạy: viên thuốc gắn cờ ignore, có việc đang làm, số bước, nút dừng và phím Escape', () => {
    const onStop = jest.fn();
    render(hud({ state: makeHudState(), onStop }));

    expect(island()?.getAttribute('data-page-agent-ignore')).toBe('true');
    expect(island()?.getAttribute('data-browser-use-ignore')).toBe('true');
    expect(island()?.getAttribute('data-screen-agent-hud')).toBe('true');
    expect(isExpanded()).toBe(false);
    expect(screen.getByText('Đang bấm "Lọc dữ liệu"')).toBeTruthy();
    expect(screen.getByLabelText('Bước 2/12')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dừng' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(isExpanded()).toBe(false);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it('bấm vào thì nở ra có yêu cầu, Mở chat, Dừng; bấm lần nữa thì thu lại', () => {
    const onStop = jest.fn();
    const onOpenChat = jest.fn();
    render(hud({ state: makeHudState(), onStop, onOpenChat }));
    expect(screen.queryByRole('button', { name: 'Mở chat' })).toBeNull();

    fireEvent.click(screen.getByText('Đang bấm "Lọc dữ liệu"'));
    expect(isExpanded()).toBe(true);
    expect(screen.getByText('Lọc danh sách nhân viên phòng Kỹ thuật')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mở chat' }));
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dừng (Esc)' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Đang bấm "Lọc dữ liệu"'));
    expect(isExpanded()).toBe(false);
  });

  it('cần xác nhận: tự nở thành hộp hỏi, viền quanh nút sắp bấm, gửi lựa chọn', () => {
    const onConfirmDecision = jest.fn();
    render(
      hud({
        state: makeHudState({
          status: 'confirming',
          confirm: {
            id: 'confirm-1',
            runId: 'run-hud',
            action: 'click',
            label: 'Xóa chứng từ',
            risk: 'destructive',
            rect: { top: 400, left: 300, width: 120, height: 40 },
          },
        }),
        onConfirmDecision,
      }),
    );

    expect(isExpanded()).toBe(true);
    const dialog = screen.getByRole('alertdialog', { name: 'Xác nhận thao tác Trợ lý' });
    expect(dialog.closest('[data-page-agent-ignore="true"]')).toBe(island());
    expect(dialog.textContent).toContain('Trợ lý sắp bấm Xóa chứng từ');
    const ring = document.querySelector<HTMLElement>('[data-risk="destructive"]');
    expect(ring?.style.top).toBe('396px');
    expect(ring?.getAttribute('data-page-agent-ignore')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Cho phép bấm' }));
    expect(onConfirmDecision).toHaveBeenCalledWith('confirm-1', true);
    fireEvent.click(screen.getByRole('button', { name: 'Dừng lại' }));
    expect(onConfirmDecision).toHaveBeenCalledWith('confirm-1', false);
  });

  it('nút sắp bấm nằm sát đỉnh thì thẻ xác nhận hạ xuống dưới nút', () => {
    render(
      hud({
        state: makeHudState({
          status: 'confirming',
          confirm: {
            id: 'c',
            runId: 'run-hud',
            action: 'click',
            label: 'Lưu',
            risk: 'commit',
            rect: { top: 20, left: window.innerWidth / 2 - 30, width: 60, height: 30 },
          },
        }),
      }),
    );
    expect(island()?.style.top).toBe('62px');
  });

  describe('kết quả', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const outcome: AssistantScreenStatus = { runId: 'run-hud', status: 'completed', message: 'Đã mở mục Hợp đồng' };

    it('hiện kết quả thay cho phiên vừa xong rồi tự thu lại', () => {
      const { container, rerender } = render(hud({ state: makeHudState() }));
      rerender(hud({ state: null, outcome }));
      expect(screen.getAllByText('Đã mở mục Hợp đồng').length).toBeGreaterThan(0);
      expect(screen.queryByRole('button', { name: 'Dừng' })).toBeNull();

      act(() => jest.advanceTimersByTime(3200));
      expect(island()).not.toBeNull();
      act(() => jest.advanceTimersByTime(260));
      expect(container.firstChild).toBeNull();
    });

    it('câu hỏi dài thì nở sẵn, câu hỏi chỉ hiện một lần ở thân thẻ', () => {
      const question = 'Báo giá này lập cho khách nào? Có hai khách trùng tên, một ở Long An và một ở Tây Ninh.';
      render(hud({ outcome: { runId: 'run-hud', status: 'stopped', message: question } }));
      expect(isExpanded()).toBe(true);
      expect(screen.getByText('Đã dừng')).toBeTruthy();
      expect(screen.getAllByText(question)).toHaveLength(1);
      act(() => jest.advanceTimersByTime(9000));
      expect(isExpanded()).toBe(true);
    });

    it('nút dưới con trỏ biến mất (không có pointerleave) thì vẫn thu lại khi con trỏ đã ra ngoài', () => {
      render(hud({ outcome }));
      fireEvent.pointerEnter(island() as HTMLElement);
      expect(isExpanded()).toBe(true);
      fireEvent.pointerMove(document.body);
      expect(isExpanded()).toBe(false);
    });

    it('đang rê chuột vào kết quả thì không tự thu', () => {
      render(hud({ outcome }));
      fireEvent.pointerEnter(island() as HTMLElement);
      act(() => jest.advanceTimersByTime(20_000));
      expect(island()).not.toBeNull();
      fireEvent.pointerLeave(island() as HTMLElement);
      act(() => jest.advanceTimersByTime(3200));
      act(() => jest.advanceTimersByTime(260));
      expect(island()).toBeNull();
    });
  });

  describe('nhận yêu cầu ngay trên trang', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      resetGreetedPages();
      window.location.hash = '#quotes';
    });
    afterEach(() => {
      jest.useRealTimers();
      window.location.hash = '';
    });

    const openAsk = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Bạn đang cần trợ giúp?' }));
      return screen.getByRole('textbox', { name: 'Nhập yêu cầu' }) as HTMLTextAreaElement;
    };
    const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

    it('vào trang 2 giây thì chào, 15 giây không bấm thì thu lại, sang mục khác mới chào tiếp', () => {
      render(hud({ onAsk: jest.fn() }));
      expect(tone()).toBe('rest');
      wait(1500);
      expect(tone()).toBe('rest');
      wait(1000);
      expect(tone()).toBe('greet');
      wait(15_000);
      expect(tone()).toBe('rest');
      wait(10_000);
      expect(tone()).toBe('rest');

      window.location.hash = '#quotes/new';
      wait(5000);
      expect(tone()).toBe('rest');
      window.location.hash = '#contracts';
      wait(3000);
      expect(tone()).toBe('greet');
    });

    it('đang thao tác hoặc đang mở hộp thoại thì chưa chào', () => {
      render(hud({ onAsk: jest.fn() }));
      for (let i = 0; i < 5; i += 1) {
        wait(1000);
        fireEvent.keyDown(document.body, { key: 'a' });
      }
      expect(tone()).toBe('rest');

      const dialog = document.body.appendChild(document.createElement('div'));
      dialog.setAttribute('aria-modal', 'true');
      wait(5000);
      expect(tone()).toBe('rest');
      dialog.remove();
      wait(1000);
      expect(tone()).toBe('greet');
    });

    it('bấm vào thì nở thành ô nhập đang có con trỏ; Enter gửi, Shift+Enter và lúc ghép dấu thì không', () => {
      const onAsk = jest.fn();
      render(hud({ onAsk }));
      const input = openAsk();
      expect(isExpanded()).toBe(true);
      expect(document.activeElement).toBe(input);

      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onAsk).not.toHaveBeenCalled();
      fireEvent.change(input, { target: { value: '  Mở mục Hợp đồng ' } });
      fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
      fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
      expect(onAsk).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onAsk).toHaveBeenCalledTimes(1);
      expect(onAsk).toHaveBeenCalledWith('Mở mục Hợp đồng');
      expect(tone()).toBe('rest');
    });

    it('Esc hoặc bấm ra ngoài thì thu lại; chữ gõ và Esc không lọt ra phím tắt của trang', () => {
      const onPageKey = jest.fn();
      window.addEventListener('keydown', onPageKey);
      render(hud({ onAsk: jest.fn() }));
      fireEvent.keyDown(openAsk(), { key: 'n' });
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
      expect(tone()).toBe('rest');
      expect(onPageKey).not.toHaveBeenCalled();
      window.removeEventListener('keydown', onPageKey);

      openAsk();
      fireEvent.pointerDown(island() as HTMLElement);
      expect(tone()).toBe('ask');
      fireEvent.pointerDown(document.body);
      expect(tone()).toBe('rest');
    });

    it('gặp lỗi thì yêu cầu còn đó để gửi lại, làm xong thì ô trống; xong việc không chào lại trang vừa mở', () => {
      const onAsk = jest.fn();
      const { rerender } = render(hud({ onAsk }));
      const input = openAsk();
      fireEvent.change(input, { target: { value: 'Mở mục Hợp đồng' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      rerender(hud({ onAsk, state: makeHudState() }));
      window.location.hash = '#contracts';
      wait(1000);
      expect(tone()).toBe('running');
      rerender(hud({ onAsk, outcome: { runId: 'r1', status: 'error', message: 'Lỗi máy chủ' } }));
      wait(3200);
      expect(tone()).toBe('rest');
      expect(openAsk().value).toBe('Mở mục Hợp đồng');
      fireEvent.pointerDown(document.body);

      rerender(hud({ onAsk, outcome: { runId: 'r2', status: 'completed', message: 'Đã mở' } }));
      wait(3200);
      wait(5000);
      expect(tone()).toBe('rest');
      expect(openAsk().value).toBe('');
    });

    it('Trợ lý hỏi lại: thẻ có ô trả lời, chờ tới khi trả lời', () => {
      const onReply = jest.fn();
      render(hud({ onAsk: jest.fn(), onReply, outcome: { runId: 'r1', status: 'stopped', message: 'Dùng tên khác?' } }));
      wait(60_000);
      expect(isExpanded()).toBe(true);
      expect(screen.getByText('Dùng tên khác?')).toBeTruthy();
      expect(screen.getByText('Cần bạn trả lời')).toBeTruthy();
      expect(screen.queryByText('Đã dừng')).toBeNull();
      const input = screen.getByRole('textbox', { name: 'Trả lời' });
      fireEvent.change(input, { target: { value: 'Thêm mới' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
      expect(onReply).toHaveBeenCalledWith('Thêm mới');
    });

    it('không nhận yêu cầu thì không hiện gì khi rảnh', () => {
      render(hud());
      wait(5000);
      expect(island()).toBeNull();
    });
  });
});
