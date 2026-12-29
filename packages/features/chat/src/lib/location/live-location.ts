import { useEffect, useState } from 'react';
import { chatApi } from '../chat-api';
import { LiveLocationManager, STORAGE_KEY, type LiveApi, type LiveEvent } from './live-location-manager';

/** Mỗi kênh chat (chat nội bộ, chat khách phía nhân viên, chat khách của từng doanh nghiệp) một bộ quản lý, vì đường API khác nhau. */
const managers = new Map<string, LiveLocationManager>();
const INTERNAL = 'chat';

function safeStorage(): { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Bộ quản lý chia sẻ vị trí trực tiếp của một kênh (dựng lần đầu dùng tới, sống suốt trang). `key` phân biệt kênh và khoá lưu trình duyệt; `api` chỉ dùng ở lần
 * dựng đầu (gọi lại cùng `key` trả bộ đã có).
 */
export function liveLocationFor(key: string, api: LiveApi): LiveLocationManager {
  let manager = managers.get(key);
  if (!manager) {
    manager = new LiveLocationManager({
      geo: typeof navigator === 'undefined' ? undefined : navigator.geolocation,
      api,
      storage: safeStorage(),
      storageKey: key === INTERNAL ? STORAGE_KEY : `${STORAGE_KEY}:${key}`,
    });
    managers.set(key, manager);
  }
  return manager;
}

/** Bộ quản lý chia sẻ vị trí trực tiếp của CHAT NỘI BỘ. */
export function liveLocation(): LiveLocationManager {
  return liveLocationFor(INTERNAL, {
    update: (conversationId, messageId, body) => chatApi.updateLocation(conversationId, messageId, body),
    stop: (conversationId, messageId) => chatApi.stopLocation(conversationId, messageId),
  });
}

/** Thiết bị này đang chia sẻ trực tiếp tin này không (cập nhật khi bắt đầu / dừng). Vắng `manager` = chat nội bộ. */
export function useIsSharing(messageId: string, manager?: LiveLocationManager): boolean {
  const [sharing, setSharing] = useState(() => (manager ?? liveLocation()).isSharing(messageId));
  useEffect(() => {
    const current = manager ?? liveLocation();
    setSharing(current.isSharing(messageId));
    return current.subscribe((event: LiveEvent) => {
      if (event.share.messageId === messageId && (event.type === 'started' || event.type === 'stopped')) setSharing(event.type === 'started');
    });
  }, [messageId, manager]);
  return sharing;
}

/** Hiện lời báo khi một lần chia sẻ bị dừng không phải do người dùng bấm (hết hạn, bị từ chối quyền...). */
export function describeStop(event: Extract<LiveEvent, { type: 'stopped' }>): string | null {
  switch (event.reason) {
    case 'permission-denied':
      return 'Đã dừng chia sẻ vị trí vì thiết bị không cho truy cập vị trí. Hãy cấp quyền vị trí rồi chia sẻ lại.';
    case 'expired':
      return 'Đã hết thời gian chia sẻ vị trí trực tiếp.';
    default:
      return null;
  }
}
