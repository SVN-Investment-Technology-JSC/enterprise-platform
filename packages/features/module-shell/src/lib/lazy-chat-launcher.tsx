'use client';

import { lazy, Suspense, type ComponentProps } from 'react';

/** Khung chat nặng (~300 KB) và chỉ hiện sau khi trang đã vẽ xong, nên tải tách khỏi gói đầu của mọi phân hệ. */
const ChatLauncherImpl = lazy(() => import('@enterprise-platform/feature-chat').then((m) => ({ default: m.ChatLauncher })));

/** Tab "Khách hàng" (SVN Connect) của khung chat: tải tách riêng, chỉ đăng ký khi tenant bật Connect và người dùng có quyền; lỗi thì bỏ qua êm. */
const ConnectTabImpl = lazy(() =>
  import('@enterprise-platform/feature-connect').then((m) => ({ default: m.ConnectChatTabRegistrar })).catch(() => ({ default: () => null })),
);

type Props = ComponentProps<typeof ChatLauncherImpl>;

export function LazyChatLauncher(props: Props) {
  return (
    <Suspense fallback={null}>
      <ChatLauncherImpl {...props} />
      <ConnectTabImpl />
    </Suspense>
  );
}
