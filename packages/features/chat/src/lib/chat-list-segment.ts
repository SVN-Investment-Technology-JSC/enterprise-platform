'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * Tab con của cột danh sách trong tab Tin nhắn khi có nguồn hội thoại ngoài (ERP Connect): "Nội bộ" (đồng nghiệp, nhóm, cuộc chung) và "Khách hàng"
 * (hội thoại với khách của mình). Không có nguồn ngoài thì không có tab con, danh sách như cũ.
 */
export type ChatListSegment = 'internal' | 'customers';

const STORAGE_KEY = 'ep.chat.listSegment';

export function readListSegment(): ChatListSegment {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(STORAGE_KEY) === 'customers' ? 'customers' : 'internal';
  } catch {
    return 'internal';
  }
}

function saveListSegment(segment: ChatListSegment): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, segment);
  } catch {
    // Không lưu được (chế độ riêng tư...): lần sau về Nội bộ.
  }
}

const SEGMENT_EVENT = 'ep-chat:list-segment';

/** Chọn tab con từ nơi khác (liên kết `#chat/khach`, đường cũ `/customers`): lưu cho lần dựng sau và báo khung đang dựng đổi ngay. */
export function requestListSegment(segment: ChatListSegment): void {
  if (typeof window === 'undefined') return;
  saveListSegment(segment);
  window.dispatchEvent(new CustomEvent<ChatListSegment>(SEGMENT_EVENT, { detail: segment }));
}

/** Tab con đang chọn, nhớ giữa các lần mở trên máy này (đọc ngay lúc dựng để lần mở đầu không lỡ mở cuộc nội bộ khi đang nhớ tab Khách hàng). */
export function useListSegment() {
  const [segment, setSegment] = useState<ChatListSegment>(readListSegment);
  const change = useCallback((next: ChatListSegment) => {
    setSegment(next);
    saveListSegment(next);
  }, []);
  useEffect(() => {
    const onRequest = (event: Event) => {
      const next = (event as CustomEvent<ChatListSegment>).detail;
      if (next === 'internal' || next === 'customers') setSegment(next);
    };
    window.addEventListener(SEGMENT_EVENT, onRequest);
    return () => window.removeEventListener(SEGMENT_EVENT, onRequest);
  }, []);
  return [segment, change] as const;
}
