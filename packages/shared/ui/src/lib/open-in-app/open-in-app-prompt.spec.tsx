import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OpenInAppPrompt } from './open-in-app-prompt';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Zalo iOS';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0';

describe('OpenInAppPrompt', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/modules/procedure#workspace/5abc');
  });
  afterEach(() => {
    cleanup();
    window.history.pushState({}, '', '/');
  });

  it('điện thoại: hỏi "Xem trên ứng dụng Savina?" và nhớ trang đang mở', async () => {
    render(<OpenInAppPrompt userAgent={IPHONE} />);
    expect(await screen.findByRole('dialog', { name: 'Xem trên ứng dụng Savina?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ĐỒNG Ý' })).toBeTruthy();
    expect(window.sessionStorage.getItem('savina_app_target')).toBe('/modules/procedure#workspace/5abc');
  });

  it('BỎ QUA: đóng và không hỏi lại trong phiên', async () => {
    const { unmount } = render(<OpenInAppPrompt userAgent={IPHONE} />);
    fireEvent.click(await screen.findByRole('button', { name: 'BỎ QUA' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    render(<OpenInAppPrompt userAgent={IPHONE} />);
    await act(async () => undefined);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('máy tính, hoặc bị tắt (trang quản trị nền tảng) thì không hỏi, nhưng vẫn nhớ trang', async () => {
    const { unmount } = render(<OpenInAppPrompt userAgent={WINDOWS} />);
    await act(async () => undefined);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.sessionStorage.getItem('savina_app_target')).toBe('/modules/procedure#workspace/5abc');
    unmount();
    render(<OpenInAppPrompt userAgent={IPHONE} enabled={false} />);
    await act(async () => undefined);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
