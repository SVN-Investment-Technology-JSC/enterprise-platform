'use client';

import { useSyncExternalStore } from 'react';
import { getChatListSourceSnapshot, subscribeChatListSource, type ChatListSource } from './chat-list-source';

/** Hook đọc nguồn hội thoại ngoài của danh sách chat (tách riêng để phần đăng ký thuần import được từ Server Component). */
export function useChatListSource(): ChatListSource | null {
  return useSyncExternalStore(subscribeChatListSource, getChatListSourceSnapshot, () => null);
}
