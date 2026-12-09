'use client';

import { DesktopPageFrame, NotificationPreferencesPanel, NotificationProvider } from '@enterprise-platform/shared-ui';

/** Đường dẫn trang tùy chọn thông báo của trợ lý máy tính (app web gốc, không có basePath). */
export const DESKTOP_NOTIFICATION_PREFERENCES_PATH = '/desktop/thong-bao';

/**
 * Tùy chọn nhận thông báo trong khung của trợ lý máy tính: mọi người đăng nhập đều có tùy chọn của mình (không cần quyền riêng). Không toast
 * (app tự báo); khi chạy trong trợ lý, kết nối realtime mang nhãn `desktop-chat` như các trang nhúng khác.
 */
export function DesktopNotificationPreferences({ search }: { readonly search: string }) {
  const inApp = typeof window !== 'undefined' && Boolean((window as unknown as { chrome?: { webview?: unknown } }).chrome?.webview);
  return (
    <DesktopPageFrame path={DESKTOP_NOTIFICATION_PREFERENCES_PATH} search={search} title="Tùy chọn thông báo">
      {() => (
        <NotificationProvider toasts={false} realtimeClient={inApp ? 'desktop-chat' : undefined}>
          <NotificationPreferencesPanel />
        </NotificationProvider>
      )}
    </DesktopPageFrame>
  );
}
