'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DraftKind } from './chat-draft';
import { ChatDraftStore, type DraftStorage } from './chat-draft-store';

const stores = new Map<string, ChatDraftStore>();
let listening = false;

function browserStorage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function hostOf(): string {
  return typeof window === 'undefined' ? '' : window.location.host;
}

/** Một kho cho mỗi (máy chủ, người dùng): tenant và người dùng khác nhau không bao giờ chung kho. */
export function chatDraftStoreFor(userId: string): ChatDraftStore {
  const host = hostOf();
  const id = `${host}|${userId.toLowerCase()}`;
  let store = stores.get(id);
  if (!store) {
    store = new ChatDraftStore(browserStorage(), { host, userId });
    stores.set(id, store);
  }
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    // Tab khác ghi nháp thì báo cho mọi kho đang có ở tab này (kho tự lọc theo khoá của mình).
    window.addEventListener('storage', (event) => {
      for (const item of stores.values()) item.handleStorageEvent(event);
    });
  }
  return store;
}

/** Quên các kho đã tạo (dùng trong test để mỗi ca bắt đầu sạch). */
export function resetChatDraftStores(): void {
  stores.clear();
}

export function useChatDraftStore(userId: string): ChatDraftStore {
  return useMemo(() => chatDraftStoreFor(userId), [userId]);
}

/** Nháp thường hiện có theo mã cuộc (cho danh sách hội thoại); tự cập nhật khi nháp đổi ở tab này hay tab khác. */
export function useDraftTexts(userId: string, kind: DraftKind): ReadonlyMap<string, string> {
  const store = useChatDraftStore(userId);
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(() => store.listText(kind));
  useEffect(() => {
    const refresh = () => setTexts(store.listText(kind));
    refresh();
    return store.subscribe((change) => {
      if (change.kind === kind && !change.edit) refresh();
    });
  }, [store, kind]);
  return texts;
}
