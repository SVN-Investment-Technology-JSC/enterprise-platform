'use client';

import { DesktopChat } from '@enterprise-platform/feature-chat';
import { useUnreadSummary } from '@enterprise-platform/feature-module-shell/unread-summary';

/** Trang chat của trợ lý máy tính có "Trợ lý tóm tắt tin chưa đọc" như khung chat của web (chat nội bộ và chat với khách), khi công ty bật Trợ lý. */
export function DesktopChatClient({ search }: { readonly search: string }) {
  const renderUnread = useUnreadSummary();
  return <DesktopChat search={search} renderUnread={renderUnread} />;
}
