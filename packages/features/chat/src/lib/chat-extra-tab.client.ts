'use client';

import { useSyncExternalStore } from 'react';
import { getChatExtraTabSnapshot, subscribeChatExtraTab, type ChatExtraTab } from './chat-extra-tab';

/** Hook đọc tab bổ sung của khung chat (tách riêng để phần đăng ký thuần không kéo hook vào Server Component). */
export function useChatExtraTab(): ChatExtraTab | null {
  return useSyncExternalStore(subscribeChatExtraTab, getChatExtraTabSnapshot, () => null);
}
