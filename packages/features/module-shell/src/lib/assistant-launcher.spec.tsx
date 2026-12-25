import { ASSISTANT_MESSAGE } from '@enterprise-platform/contracts-assistant';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PENDING_RUN_TTL_MS, savePendingRun } from './screen-agent/screen-agent-storage';

const mockAuthFetch = jest.fn();
let mockAssistantIdentity: { name: string; avatarUrl: string | null } = { name: 'ERP AI', avatarUrl: null };
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: () => <span data-testid="app-icon" />,
  AssistantAvatar: ({ src, fallback }: { src: string | null; fallback: unknown }) => (src ? <img alt="" data-testid="assistant-avatar" src={src} /> : fallback),
  useAssistantIdentity: () => mockAssistantIdentity,
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  useRealtimeEvent: jest.fn(),
}));

jest.mock('@enterprise-platform/shared-ui/context-menu', () => ({
  useGlobalContextMenu: jest.fn(),
}));

const mockRun = jest.fn();
const mockStop = jest.fn();
const mockDetach = jest.fn();
const mockSetConfig = jest.fn();
const mockResolveConfirm = jest.fn();
let capturedCallbacks: {
  onHudChange?: (state: unknown) => void;
  onStatus?: (status: unknown) => void;
} = {};

jest.mock('./screen-agent/screen-agent-controller', () => {
  const actual = jest.requireActual('./screen-agent/screen-agent-controller');
  return {
    ...actual,
    fetchScreenAgentConfig: async () => {
      const response = await mockAuthFetch('/api/assistant/v1/screen-agent/config', { cache: 'no-store' });
      if (!response.ok) {
        return { enabled: false, max_steps: 12, confirm_mode: 'all-mutations', disable_named_tool_choice: false };
      }
      return response.json();
    },
    ErpScreenAgent: jest.fn().mockImplementation((options: typeof capturedCallbacks) => {
      capturedCallbacks = options;
      return {
        run: mockRun,
        stop: mockStop,
        detach: mockDetach,
        setConfig: mockSetConfig,
        resolveConfirm: mockResolveConfirm,
      };
    }),
  };
});

import { AssistantLauncher } from './assistant-launcher';

function jsonReply(data: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 404, json: async () => data } as unknown as Response;
}

describe('AssistantLauncher + Screen Agent', () => {
  beforeEach(() => {
    mockAuthFetch.mockReset();
    mockRun.mockReset();
    mockStop.mockReset();
    mockDetach.mockReset();
    mockSetConfig.mockReset();
    mockResolveConfirm.mockReset();
    capturedCallbacks = {};
    window.sessionStorage.clear();

    mockAuthFetch.mockImplementation(async (url: string) => {
      if (url.includes('/api/platform/v1/modules/catalog')) {
        return jsonReply({
          modules: [{ key: 'assistant', entitlementStatus: 'active' }],
        });
      }
      if (url.includes('/api/assistant/v1/screen-agent/config')) {
        return jsonReply({
          enabled: true,
          max_steps: 12,
          confirm_mode: 'all-mutations',
          disable_named_tool_choice: false,
        });
      }
      return jsonReply({}, false);
    });
  });

  it('gắn cờ ignore lên nút Trợ lý và ngăn chat, gửi screenCapability khi ready, chạy/dừng theo postMessage', async () => {
    render(<AssistantLauncher />);

    const launcherButton = await screen.findByRole('button', { name: 'ERP AI (Ctrl+/)' });
    expect(launcherButton.getAttribute('data-page-agent-ignore')).toBe('true');
    expect(launcherButton.getAttribute('data-browser-use-ignore')).toBe('true');

    fireEvent.click(launcherButton);
    const panel = document.getElementById('savina-assistant-panel');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute('data-page-agent-ignore')).toBe('true');
    expect(panel?.getAttribute('data-browser-use-ignore')).toBe('true');
    expect(panel?.hasAttribute('hidden')).toBe(false);

    const iframe = screen.getByTitle('ERP AI') as HTMLIFrameElement;
    const postMessage = jest.fn();
    const fakeContentWindow = { postMessage } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: fakeContentWindow });

    // Khung chat báo ready -> nhận screenCapability
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeContentWindow,
          data: { type: ASSISTANT_MESSAGE.ready },
        }),
      );
    });

    await waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: ASSISTANT_MESSAGE.screenCapability,
          enabled: true,
          maxSteps: 12,
          confirmMode: 'all-mutations',
        },
        window.location.origin,
      );
    });

    // Khung chat gửi screenRun -> đóng ngăn chat và chạy ErpScreenAgent
    mockRun.mockImplementation(async (runId: string, task: string) => {
      capturedCallbacks.onHudChange?.({
        runId,
        task,
        status: 'running',
        step: 1,
        maxSteps: 12,
        actionLabel: 'Đang quan sát màn hình...',
      });
      capturedCallbacks.onStatus?.({
        runId,
        status: 'running',
        step: 1,
        maxSteps: 12,
        action: 'Đang quan sát màn hình...',
      });
      return { runId, status: 'completed', step: 1, maxSteps: 12, message: 'Xong' };
    });

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeContentWindow,
          data: {
            type: ASSISTANT_MESSAGE.screenRun,
            runId: 'run-msg-1',
            task: 'Mở danh sách hợp đồng',
          },
        }),
      );
    });

    expect(panel?.hasAttribute('hidden')).toBe(true);
    expect(mockRun).toHaveBeenCalledWith('run-msg-1', 'Mở danh sách hợp đồng');
    expect(document.getElementById('savina-screen-agent-hud')).not.toBeNull();
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-msg-1',
        status: 'running',
        step: 1,
        maxSteps: 12,
        action: 'Đang quan sát màn hình...',
      },
      window.location.origin,
    );

    // Trợ lý chuyển mục (đổi hash) rồi báo tiến độ: khung chat không được tải lại, nếu không mất hội thoại và kết quả
    const frameSrc = iframe.getAttribute('src');
    await act(async () => {
      window.location.hash = '#contracts';
      capturedCallbacks.onHudChange?.({
        runId: 'run-msg-1',
        task: 'Mở danh sách hợp đồng',
        status: 'running',
        step: 2,
        maxSteps: 12,
        actionLabel: 'Đang quan sát bước 2/12...',
      });
    });
    expect(screen.getByTitle('ERP AI')).toBe(iframe);
    expect(iframe.getAttribute('src')).toBe(frameSrc);
    window.location.hash = '';

    // Khung chat gửi screenStop -> gọi stop()
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeContentWindow,
          data: { type: ASSISTANT_MESSAGE.screenStop, runId: 'run-msg-1' },
        }),
      );
    });
    expect(mockStop).toHaveBeenCalledTimes(1);
  });

  it('tự động nối tiếp PendingScreenRun từ sessionStorage khi trang mới mount', async () => {
    const now = Date.now();
    const pending = {
      runId: 'run-cross-1',
      task: 'Mở đơn nghỉ phép của tôi',
      remainingSteps: 6,
      maxSteps: 12,
      confirmMode: 'all-mutations' as const,
      originPath: '/modules/workspace',
      historySummary: ['click_element_by_index: Mở HRM'],
      startedAt: now - 2000,
      expiresAt: now + PENDING_RUN_TTL_MS,
    };
    savePendingRun(pending);

    render(<AssistantLauncher />);

    await waitFor(() => {
      expect(mockRun).toHaveBeenCalledWith('run-cross-1', 'Mở đơn nghỉ phép của tôi', pending);
    });
  });

  it('gõ yêu cầu ngay trên trang thì chạy luôn, không mở chat; Trợ lý hỏi lại thì câu trả lời đi kèm yêu cầu gốc và câu hỏi', async () => {
    render(<AssistantLauncher />);
    fireEvent.click(await screen.findByRole('button', { name: 'Bạn đang cần trợ giúp?' }));

    const question = 'Không tìm thấy "Điện lực Long An". Bạn muốn dùng tên khác hay thêm mới?';
    mockRun.mockImplementationOnce(async (runId: string) => {
      capturedCallbacks.onStatus?.({ runId, status: 'stopped', message: question });
      return { runId, status: 'stopped', step: 3, maxSteps: 12, message: question, asked: true };
    });
    const input = screen.getByRole('textbox', { name: 'Nhập yêu cầu' });
    fireEvent.change(input, { target: { value: 'Lập báo giá cho Điện lực Long An.' } });
    await act(async () => void fireEvent.keyDown(input, { key: 'Enter' }));

    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(mockRun.mock.calls[0]).toEqual([expect.any(String), 'Lập báo giá cho Điện lực Long An.']);
    expect(document.getElementById('savina-assistant-panel')).toBeNull();
    expect(screen.getByText(question)).toBeTruthy();

    const reply = screen.getByRole('textbox', { name: 'Trả lời' });
    fireEvent.change(reply, { target: { value: 'Thêm mới' } });
    await act(async () => void fireEvent.keyDown(reply, { key: 'Enter' }));
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(mockRun.mock.calls[1]?.[1]).toBe(
      `Lập báo giá cho Điện lực Long An.\nTrợ lý hỏi: ${question}\nTrả lời: Thêm mới`,
    );
    expect(mockRun.mock.calls[1]?.[0]).not.toBe(mockRun.mock.calls[0]?.[0]);
  });

  it('mở ngăn chat thì cất viên thuốc, đóng thì hiện lại; ẩn nút vẫn còn viên thuốc', async () => {
    const { rerender } = render(<AssistantLauncher />);
    const hud = () => document.getElementById('savina-screen-agent-hud');
    await waitFor(() => expect(hud()).not.toBeNull());
    const button = screen.getByRole('button', { name: 'ERP AI (Ctrl+/)' });
    fireEvent.click(button);
    await waitFor(() => expect(hud()).toBeNull());
    fireEvent.click(button);
    expect(hud()).not.toBeNull();

    rerender(<AssistantLauncher hideButton />);
    expect(screen.queryByRole('button', { name: 'ERP AI (Ctrl+/)' })).toBeNull();
    expect(hud()).not.toBeNull();
  });

  it('tên + ảnh do công ty đặt: nút, ngăn chat và khung chat dùng tên đó, nút hiện ảnh thay icon', async () => {
    mockAssistantIdentity = { name: 'Posotec AI', avatarUrl: '/api/platform/v1/assistant-identity/avatar?v=2' };
    try {
      render(<AssistantLauncher />);
      const button = await screen.findByRole('button', { name: 'Posotec AI (Ctrl+/)' });
      expect(button.querySelector('[data-testid="assistant-avatar"]')?.getAttribute('src')).toBe('/api/platform/v1/assistant-identity/avatar?v=2');
      fireEvent.click(button);
      expect(screen.getByTitle('Posotec AI')).toBeTruthy();
      expect(document.getElementById('savina-assistant-panel')?.getAttribute('aria-label')).toBe('Posotec AI');
    } finally {
      mockAssistantIdentity = { name: 'ERP AI', avatarUrl: null };
    }
  });
});
