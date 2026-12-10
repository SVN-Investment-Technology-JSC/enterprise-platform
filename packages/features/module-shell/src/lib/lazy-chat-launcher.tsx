'use client';

import { lazy, Suspense, type ComponentProps } from 'react';

/** Khung chat nặng (~300 KB) và chỉ hiện sau khi trang đã vẽ xong, nên tải tách khỏi gói đầu của mọi phân hệ. */
const ChatLauncherImpl = lazy(() => import('@enterprise-platform/feature-chat').then((m) => ({ default: m.ChatLauncher })));

type Props = ComponentProps<typeof ChatLauncherImpl>;

export function LazyChatLauncher(props: Props) {
  return (
    <Suspense fallback={null}>
      <ChatLauncherImpl {...props} />
    </Suspense>
  );
}
