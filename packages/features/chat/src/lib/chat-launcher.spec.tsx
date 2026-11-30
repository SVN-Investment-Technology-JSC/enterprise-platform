/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatLauncher } from './chat-launcher';
import { LAUNCHER_POSITION_KEY } from './launcher-position';

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';

/** Mọi API trả cùng một nội dung (như test của các phân hệ giả `fetch`), trừ những đường dẫn được chỉ định. */
function mockFetch(byPath: Record<string, unknown>, fallback: unknown) {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.keys(byPath).find((path) => url.includes(path));
    const body = match ? byPath[match] : fallback;
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
}

describe('ChatLauncher', () => {
  const originalFetch = global.fetch;
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    consoleError.mockRestore();
  });

  it('API trả dữ liệu không phải hồ sơ người dùng thì không hiện chat và không làm hỏng trang', async () => {
    mockFetch({}, { tenantId: 'tenant-test', definitions: [], instances: [] });
    const { container } = render(<ChatLauncher />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.innerHTML).toBe('');
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('có hồ sơ nhưng danh sách trò chuyện, danh bạ, trạng thái trả dữ liệu lạ thì nút chat vẫn hiện', async () => {
    mockFetch({ '/profile': { userId: ME, fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null } }, { unexpected: true });
    render(<ChatLauncher />);
    expect(await screen.findByRole('button', { name: 'Mở chat nội bộ' })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('button', { name: 'Mở chat nội bộ' })).toBeTruthy();
    expect(consoleError).not.toHaveBeenCalled();
  });
  describe('kéo thả nút', () => {
    const profile = { '/profile': { userId: ME, fullName: 'Hồ Thọ', email: 'tho@test.local', avatarVersion: null } };

    beforeEach(() => {
      // jsdom chưa có PointerEvent: dùng MouseEvent để sự kiện mang theo toạ độ và pointerId.
      if (!('PointerEvent' in window)) {
        class TestPointerEvent extends MouseEvent {
          readonly pointerId: number;
          constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
            super(type, init);
            this.pointerId = init.pointerId ?? 1;
          }
        }
        Object.defineProperty(window, 'PointerEvent', { value: TestPointerEvent, configurable: true });
      }
      window.localStorage.clear();
      Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 700, configurable: true });
      jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 900, top: 600, width: 54, height: 54, right: 954, bottom: 654, x: 900, y: 600, toJSON: () => ({}) });
    });

    afterEach(() => jest.restoreAllMocks());

    it('kéo sang chỗ khác thì đổi vị trí, nhớ lại và không mở khung chat', async () => {
      mockFetch(profile, { unexpected: true });
      render(<ChatLauncher />);
      const button = await screen.findByRole('button', { name: 'Mở chat nội bộ' });
      fireEvent.pointerDown(button, { clientX: 920, clientY: 620, button: 0, pointerId: 1 });
      fireEvent.pointerMove(button, { clientX: 520, clientY: 320, pointerId: 1 });
      fireEvent.pointerUp(button, { clientX: 520, clientY: 320, pointerId: 1 });
      fireEvent.click(button);
      expect((button as HTMLElement).style.left).toBe('500px');
      expect((button as HTMLElement).style.top).toBe('300px');
      expect(JSON.parse(window.localStorage.getItem(LAUNCHER_POSITION_KEY) ?? 'null')).toEqual({ left: 500, top: 300 });
      expect(button.getAttribute('aria-expanded')).toBe('false');
    });

    it('chỉ bấm (không kéo) thì mở khung chat và giữ nguyên vị trí', async () => {
      mockFetch(profile, { unexpected: true });
      render(<ChatLauncher />);
      const button = await screen.findByRole('button', { name: 'Mở chat nội bộ' });
      fireEvent.pointerDown(button, { clientX: 920, clientY: 620, button: 0, pointerId: 1 });
      fireEvent.pointerUp(button, { clientX: 921, clientY: 620, pointerId: 1 });
      fireEvent.click(button);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect((button as HTMLElement).style.left).toBe('');
    });

    it('mở trang với vị trí đã lưu thì nút nằm đúng chỗ đó; bấm đúp để về mặc định', async () => {
      window.localStorage.setItem(LAUNCHER_POSITION_KEY, JSON.stringify({ left: 200, top: 150 }));
      mockFetch(profile, { unexpected: true });
      render(<ChatLauncher />);
      const button = await screen.findByRole('button', { name: /Mở chat nội bộ/ });
      await waitFor(() => expect((button as HTMLElement).style.left).toBe('200px'));
      fireEvent.doubleClick(button);
      await waitFor(() => expect((button as HTMLElement).style.left).toBe(''));
      expect(window.localStorage.getItem(LAUNCHER_POSITION_KEY)).toBeNull();
    });
  });
});
